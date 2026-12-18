/**
 * @file Turns an image address Asciidoctor wrote into the project file it names, and a project file into
 * the address that serves it, so a name is encoded exactly once between the document and the server.
 *
 * Asciidoctor copies an image target into `src` almost as written: it encodes spaces as `%20` and
 * escapes `&` for HTML, and leaves `%`, `#` and `?` alone. Put in front of the image endpoint as it
 * stands, `a#b.png` becomes a fragment, `50%.png` a malformed escape, and `a b.png` reaches the server
 * already encoded. Both the preview and the HTML export read the file's path back first, through the same
 * sandbox the editor and the PDF export resolve the target with, then encode it.
 *
 * One target is beyond reading back from what Asciidoctor writes: one that does not decode and holds a
 * literal `%20`. `image::50% off%20.png[]` and `image::50% off .png[]` both become `50%%20off%20.png`,
 * yet the editor and the PDF export refuse the first and show the second. The preview therefore hands
 * Asciidoctor such a target with its `%` escaped ({@link unambiguousImageTarget}), so the address it
 * writes decodes once to the target exactly as written. A block image's target is copied into `src`
 * without its `"`, `<` and `>` escaped, which would end the attribute or the tag early; those are
 * handed to Asciidoctor escaped too.
 */

import { readsAsUri } from '@asciidocollab/asciidoc-core';
import { resolveSandboxedPath } from './sandbox-path';

/** The HTML escapes Asciidoctor may write into an attribute value, and what each stands for. */
const HTML_ESCAPES: ReadonlyMap<string, string> = new Map([
  ['&amp;', '&'],
  ['&lt;', '<'],
  ['&gt;', '>'],
  ['&quot;', '"'],
  ['&#39;', "'"],
  ['&#x27;', "'"],
]);

/** One HTML escape, matched without backtracking. */
const HTML_ESCAPE = /&(?:amp|lt|gt|quot|#39|#x27);/g;

/** A path from the root, which Asciidoctor does not join to `imagesdir` either. */
const ROOTED_TARGET = /^[/\\]/;

/**
 * Whether Asciidoctor leaves `target` as it is: a URL (`https:`, `data:`, `fig:1.png`), or a path from
 * the root. It is not joined to `imagesdir`, and the worker passes its address through untouched.
 *
 * @param target - An image target or an `imagesdir`.
 * @returns True when Asciidoctor uses it unchanged.
 */
function unjoined(target: string): boolean {
  return readsAsUri(target) || ROOTED_TARGET.test(target);
}

/** The characters that end an HTML attribute value or tag, which Asciidoctor copies into `src` as they are. */
const ENDS_ATTRIBUTE = /["<>]/g;

/** The escape of each of {@link ENDS_ATTRIBUTE}'s characters, which the sandbox decodes back. */
const ATTRIBUTE_ESCAPES: ReadonlyMap<string, string> = new Map([
  ['"', '%22'],
  ['<', '%3C'],
  ['>', '%3E'],
]);

/**
 * Whether `value` survives one `decodeURIComponent`.
 *
 * @param value - The text to try.
 * @returns False when it holds a malformed escape.
 */
function decodes(value: string): boolean {
  try {
    decodeURIComponent(value);
    return true;
  } catch {
    return false;
  }
}

/**
 * The target to hand Asciidoctor in place of an image target whose address would not read back to the
 * path as written. Asciidoctor only encodes spaces, so the address of a target whose path does not
 * decode cannot tell a space from a literal `%20`; with every `%` escaped as `%25` the address decodes
 * once to exactly the folder and target, which the sandbox then reads as the editor reads the target:
 * as written, refused when it holds an escape. And a `"`, `<` or `>` would end the `src` attribute or
 * the tag it is copied into, so each is escaped as well, which the sandbox decodes back.
 *
 * @param target - The macro target, as Asciidoctor holds it (attribute references already replaced).
 * @param imagesDirectory - The `imagesdir` in effect at the macro, or null when none is set.
 * @returns Null when Asciidoctor's own address reads back unambiguously; otherwise the folder and the
 *   target joined and escaped, to be given to Asciidoctor with no `imagesdir` of its own.
 */
export function unambiguousImageTarget(target: string, imagesDirectory: string | null): string | null {
  if (unjoined(target)) return null;
  const directory = imagesDirectory ?? '';
  if (unjoined(directory)) return null;
  const joined = directory === '' ? target : `${directory}${directory.endsWith('/') ? '' : '/'}${target}`;
  const decodable = decodes(joined);
  if (decodable && !joined.includes('"') && !joined.includes('<') && !joined.includes('>')) return null;
  return (decodable ? joined : joined.replaceAll('%', '%25')).replaceAll(ENDS_ATTRIBUTE, (character) => ATTRIBUTE_ESCAPES.get(character) ?? character);
}

/**
 * Undoes the one escape Asciidoctor adds, a space as `%20`, when the address as a whole does not decode.
 * An image macro's address always decodes ({@link unambiguousImageTarget}); this reads the rest, such
 * as a `fallback=` picture, as well as it can: the spaces are taken to be the only escapes in it.
 *
 * @param source - The address with its HTML escapes already undone.
 * @returns The address the sandbox decodes exactly as it decodes the target.
 */
function withAsciidoctorSpacesReadBack(source: string): string {
  try {
    decodeURIComponent(source);
    return source;
  } catch {
    return source.replaceAll('%20', ' ');
  }
}

/**
 * The project-relative path of the file an image `src` written by Asciidoctor names, read exactly as the
 * editor and the PDF export read the target: decoded once, and refused when it leaves the project or
 * still holds an escape. A refused image is shown nowhere, so the preview and the PDF agree on it.
 *
 * @param source - The `src` attribute's value as it appears in the HTML, relative to the image folder.
 * @returns The path, with `/` between folders and without a leading `./`; null when the sandbox refuses it.
 */
export function projectPathOfImageSource(source: string): string | null {
  const unescaped = source.replaceAll(HTML_ESCAPE, (escape) => HTML_ESCAPES.get(escape) ?? escape);
  // Asciidoctor wrote a URL (`fig:1.png` is one to it) as it was: no project file, as for the editor.
  if (readsAsUri(unescaped)) return null;
  const resolved = resolveSandboxedPath('', withAsciidoctorSpacesReadBack(unescaped));
  return resolved.ok ? resolved.path : null;
}

/**
 * Encodes a project-relative path for an address, each name once and the `/` between them kept, so
 * the server, which decodes once, reads back exactly this path.
 *
 * @param path - A project-relative path.
 * @returns The path, ready to follow the image endpoint's base.
 */
export function encodeProjectPath(path: string): string {
  return path
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}
