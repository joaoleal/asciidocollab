/**
 * Enumerate the binary assets an AsciiDoc project references, so the in-browser PDF pipeline can fetch
 * their bytes and mount them for embedding. This is a PURE function over the reachable text files plus
 * the render attribute seed (no React, no I/O), so it is unit-testable in isolation.
 *
 * Two kinds of asset are collected:
 *  - IMAGES: every block (`image::`) and inline (`image:`) macro target across the reachable sources,
 *    resolved through {@link resolveImageTarget} so the returned project-relative path is IDENTICAL to
 *    the one Asciidoctor-PDF resolves the macro to (`:imagesdir:` + target, normalized). Mounting the
 *    fetched bytes at that exact key is what makes the engine find the picture instead of rendering its
 *    not-found placeholder.
 *  - FONTS: the font files a custom `:pdf-theme:` names in its font catalog, resolved relative to the
 *    theme file's own directory (asciidoctor-pdf's default). This is a targeted scan of the theme YAML,
 *    not a whole-tree sweep: any token that does not name a real font simply 404s on fetch and is
 *    skipped, so the scan is a safe superset.
 *
 * Remote/absolute/traversal targets are never returned — {@link resolveImageTarget} and the sandbox
 * guard reject them — so nothing outside the project is ever fetched (the no-egress invariant); the
 * render pipeline's own image-guard stage warns about those references separately.
 */

import { readsAsUri } from '@asciidocollab/asciidoc-core';
import { resolveThemePath, stripSoftDefault } from '@asciidocollab/shared';
import { literalImagePath, resolveImageTarget } from '@/lib/asciidoc/include-path';
import { resolveSandboxedPath } from '@/lib/asciidoc/sandbox-path';

/**
 * Matches an AsciiDoc block (`image::`) or inline (`image:`) macro, capturing the raw target. Mirrors
 * the render pipeline's image-guard scan so enumeration and the engine agree on what is referenced: the
 * target run excludes `[` and line breaks and is tempered with `(?!image:)` (so it halts at the next
 * macro and stays linear-time), and the attribute run excludes both brackets so it halts at the next `[`.
 */
const IMAGE_MACRO_PATTERN = /image:(:)?((?:(?!image:)[^[\n\r])+)\[[^\][]*\]/g;

/**
 * Text files that are not AsciiDoc and that the engine reads on its own terms: a theme, whose `image:`
 * values resolve from the theme's own folder, and a bibliography.
 */
const NON_DOCUMENT_FILE = /\.(?:ya?ml|bib)$/i;

/** A word character preceding `image:` means it is part of a larger token, not a macro. */
const WORD_CHARACTER = /\w/;

/**
 * A path-like token (no whitespace, quotes, colons, or brackets) as a theme font catalog names a font
 * file. A single character class keeps the scan linear-time; the font-extension test is done in code.
 */
const FONT_TOKEN_PATTERN = /[^\s'":\][]+/g;

/** Embeddable font-file extensions a theme catalog entry may point at. */
const FONT_FILE_EXTENSIONS: readonly string[] = ['.ttf', '.otf', '.woff', '.woff2'];

/**
 * Placeholders the RENDERER expands to a directory inside itself, which the project therefore never
 * contains and must never be asked for.
 *
 * `GEM_FONTS_DIR/notoserif-regular-subset.ttf` looks exactly like a project-relative font path — no
 * scheme, no `..` — so the sandbox check accepts it and it is reported as a font the project is
 * missing. The gem's own default theme names eight of them, and a newly created theme is a copy of
 * that file, so without this the first thing an author sees after creating a theme is eight
 * warnings about fonts that are in fact applied correctly.
 */
const RENDERER_FONT_DIR_PLACEHOLDERS: readonly string[] = ['GEM_FONTS_DIR'];

/** The name of an attribute entry, at the start of the line that sets it. */
const ATTRIBUTE_ENTRY = /^:[\w][\w-]*:/;

/** Plain, React-free inputs to {@link collectReferencedAssetPaths}. */
export interface CollectReferencedAssetsInput {
  /** The reachable project text files (project-relative path → content) to scan for asset references. */
  readonly files: Readonly<Record<string, string>>;
  /** Paths of the files the document only shows as they are, in a listing: they hold no image macro. */
  readonly verbatimPaths?: readonly string[];
  /**
   * The render attribute seed (lowercase name → value); supplies `:imagesdir:` and `:pdf-theme:`. A
   * value may end in the soft-default `@`, which is read off as Asciidoctor reads it.
   */
  readonly attributes: ReadonlyMap<string, string>;
  /**
   * The attributes Asciidoctor renders positions of a file with (the project's render options, then
   * the includers above the include point, then the file's own lines above the position), so an
   * `image::` target resolves under the `imagesdir` in effect at its macro. Without it every macro
   * resolves against {@link CollectReferencedAssetsInput.attributes}.
   */
  readonly attributesAt?: ImageAttributesAt;
}

/**
 * Answers the attributes in effect at positions of one project file.
 *
 * @param path - The file's project-relative path.
 * @param content - The file's text, which the positions index.
 * @param positions - Character offsets into `content`.
 * @returns One attribute map per position, in the order of `positions`; undefined while nothing is
 *   known about the project's include tree yet, when the render seed applies.
 */
export type ImageAttributesAt = (
  path: string,
  content: string,
  positions: readonly number[],
) => ReadonlyArray<ReadonlyMap<string, string>> | undefined;

/**
 * The render seed as Asciidoctor reads it: a project render option carries the `@` that lets a
 * document override it, and Asciidoctor drops the marker from the value, so `images@` is the folder
 * `images`.
 */
function seedValues(input: CollectReferencedAssetsInput): ReadonlyMap<string, string> {
  return new Map([...input.attributes].map(([name, value]) => [name, stripSoftDefault(value)]));
}

/** One image macro: its target as written, and the attributes that target resolves against. */
interface ImageMacro {
  readonly target: string;
  readonly attributes: ReadonlyMap<string, string>;
}

/**
 * The position whose attributes an image macro resolves against. That is the macro itself, unless it is
 * the value of an attribute entry (`:title-logo-image: image:logo.svg[]`): the engine reads that value
 * once the whole header is done, so the `imagesdir` that counts is the one at the header's end.
 */
function scopePosition(content: string, position: number): number {
  const lineStart = content.lastIndexOf('\n', position - 1) + 1;
  if (!ATTRIBUTE_ENTRY.test(content.slice(lineStart, position))) return position;
  const blankLine = /\r?\n[ \t]*(?:\r?\n|$)/.exec(content.slice(position));
  return blankLine === null ? content.length : position + blankLine.index + blankLine[0].length;
}

/**
 * Every image macro in each file, with the attributes its target resolves against: those in effect
 * at the macro when `attributesAt` is given, otherwise the render seed.
 */
function imageMacros(input: CollectReferencedAssetsInput): ImageMacro[] {
  const macros: ImageMacro[] = [];
  const seed = seedValues(input);
  for (const [path, content] of Object.entries(input.files)) {
    if (NON_DOCUMENT_FILE.test(path) || input.verbatimPaths?.includes(path)) continue;
    const found: Array<{ position: number; target: string }> = [];
    IMAGE_MACRO_PATTERN.lastIndex = 0;
    for (let match = IMAGE_MACRO_PATTERN.exec(content); match !== null; match = IMAGE_MACRO_PATTERN.exec(content)) {
      if (match.index > 0 && WORD_CHARACTER.test(content.charAt(match.index - 1))) continue;
      const target = match[2].trim();
      if (target.length > 0) found.push({ position: scopePosition(content, match.index), target });
    }
    if (found.length === 0) continue;
    const scopes = input.attributesAt?.(path, content, found.map(({ position }) => position));
    for (const [index, { target }] of found.entries()) {
      macros.push({ target, attributes: scopes?.[index] ?? seed });
    }
  }
  return macros;
}

/**
 * The project-relative path of the theme file, so its named fonts can be resolved relative to its own
 * directory. An explicit `:pdf-theme:` wins; otherwise the first `*-theme.<yml|yaml>` in sorted order.
 */
function discoverThemePath(input: CollectReferencedAssetsInput): string | null {
  const explicit = seedValues(input).get('pdf-theme')?.trim();
  const declared = explicit !== undefined && explicit !== '';
  const resolved = resolveThemePath(explicit, Object.keys(input.files));
  if (resolved === undefined) return null;
  // Only a DECLARED path is untrusted: a discovered one came from the project's own file list.
  if (!declared) return resolved;
  const sandboxed = resolveSandboxedPath('', resolved);
  return sandboxed.ok && input.files[sandboxed.path] !== undefined ? sandboxed.path : null;
}

/** Add the pictures the theme YAML names with `image:` values, resolved from the theme's own folder, into `paths`. */
function collectThemeImagePaths(themePath: string, themeContent: string, paths: Set<string>): void {
  IMAGE_MACRO_PATTERN.lastIndex = 0;
  for (let match = IMAGE_MACRO_PATTERN.exec(themeContent); match !== null; match = IMAGE_MACRO_PATTERN.exec(themeContent)) {
    const target = match[2].trim();
    // A remote picture is never fetched, and a target that still names an attribute names no file yet.
    if (readsAsUri(target) || target.includes('{')) continue;
    const resolved = resolveSandboxedPath(themePath, target);
    if (resolved.ok) paths.add(resolved.path);
  }
}

/**
 * Whether a referenced path names a font file rather than a picture. A theme names both, and only a font
 * belongs in the engine's font list or in a warning about a missing typeface.
 *
 * @param path - A project-relative path from {@link collectReferencedAssetPaths}.
 * @returns True for a `.ttf`, `.otf`, `.woff` or `.woff2` file, whatever the case of its extension.
 */
export function isFontPath(path: string): boolean {
  const lower = path.toLowerCase();
  return FONT_FILE_EXTENSIONS.some((extension) => lower.endsWith(extension));
}

/** Add the font files the theme YAML names, resolved relative to the theme file's directory, into `paths`. */
function collectFontPaths(themePath: string, themeContent: string, paths: Set<string>): void {
  const tokens = themeContent.match(FONT_TOKEN_PATTERN);
  if (tokens === null) return;
  for (const token of tokens) {
    if (!isFontPath(token)) continue;
    // The renderer resolves these itself, out of its own bundle; the project has no such file and
    // asking for one produces a warning about a font that is actually working.
    if (RENDERER_FONT_DIR_PLACEHOLDERS.some((placeholder) => token.startsWith(placeholder))) continue;
    const resolved = resolveSandboxedPath(themePath, token);
    if (resolved.ok) paths.add(resolved.path);
  }
}

/**
 * Collect the project-relative paths of every binary asset the reachable document references.
 *
 * @param input - The reachable text files and the render attribute seed.
 * @returns The de-duplicated asset paths, sorted for deterministic fetch order.
 */
export function collectReferencedAssetPaths(input: CollectReferencedAssetsInput): string[] {
  const paths = new Set<string>();
  for (const { target, attributes } of imageMacros(input)) {
    // resolveImageTarget applies `{attr}` substitution + `:imagesdir:` and yields the SAME normalized
    // path the engine resolves the macro to; remote/absolute/escaping targets return ok:false and are
    // dropped here so they are never fetched.
    const resolved = resolveImageTarget(target, attributes);
    if (resolved.ok) paths.add(resolved.path);
  }
  const themePath = discoverThemePath(input);
  if (themePath !== null) {
    const themeContent = input.files[themePath];
    if (themeContent !== undefined) {
      collectFontPaths(themePath, themeContent, paths);
      collectThemeImagePaths(themePath, themeContent, paths);
    }
  }
  return [...paths].toSorted();
}

/**
 * Where Asciidoctor-PDF will look for each picture whose target holds an escape, mapped to the file the
 * preview and the editor read that target as. Asciidoctor-PDF reads `image::a%20b.png[]` literally;
 * every other reader in the app decodes it once to `a b.png`. Giving the export the bytes of `a b.png`
 * under the literal name too makes all of them show the same file.
 *
 * @param input - The reachable text files and the render attribute seed.
 * @returns Literal path → the project path the reference resolves to, only where the two differ.
 */
export function imageTargetAliases(input: CollectReferencedAssetsInput): Map<string, string> {
  const aliases = new Map<string, string>();
  for (const { target, attributes } of imageMacros(input)) {
    const resolved = resolveImageTarget(target, attributes);
    const literal = literalImagePath(target, attributes);
    if (resolved.ok && literal !== null && literal !== resolved.path) aliases.set(literal, resolved.path);
  }
  return aliases;
}
