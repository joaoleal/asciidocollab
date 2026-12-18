import { resolveSandboxedPath, type SandboxedPathResult } from '../value-objects/files/sandboxed-path';
import { relativeProjectPath } from '../value-objects/files/relative-project-path';
// `{ref}` expansion is the shared zero-dependency authority so the editor and server resolve targets
// identically; imported for use below AND re-exported so existing domain consumers keep importing it
// from this module.
import { readsAsUri, substitutePathAttributes } from '@asciidocollab/asciidoc-core';
export { substitutePathAttributes } from '@asciidocollab/asciidoc-core';

/**
 * Centralized AsciiDoc include/image target resolution (Constitution IX).
 *
 * This is the ONE place that turns a raw `include::`/`image::` macro target into a
 * sandboxed project-relative path. Every resolver — the editor symbol index, the
 * preview assembler, Ctrl+click navigation, and the move/rename rewrite — must go
 * through here so the resolution rules cannot drift between sites (the divergence
 * that previously let a path resolve for navigation but not for diagnostics).
 *
 * Two AsciiDoc rules are applied before the {@link resolveSandboxedPath} security
 * boundary:
 *  1. Attribute substitution — `{name}` references in the target are replaced with
 *     the attribute's value (e.g. `include::{partsdir}/intro.adoc[]`). Names are
 *     case-insensitive (Asciidoctor downcases them); unknown references are left
 *     intact so the target simply fails to resolve rather than silently changing.
 *  2. `imagesdir` — `image::` targets are resolved relative to the `:imagesdir:`
 *     attribute (when set), exactly as Asciidoctor does; `include::` ignores it.
 *
 * NON-AUTHORITATIVE MIRROR: `apps/web/src/lib/asciidoc/include-path.ts` re-implements
 * these same rules for the in-browser editor (a server round-trip per keystroke is
 * not viable). Keep the two in sync.
 */

// A path from the root of a disk: Asciidoctor never joins `imagesdir` to it, and the sandbox refuses it.
const ABSOLUTE_RE = /^(?:[/\\]|[A-Za-z]:[/\\])/;
/** What a target Asciidoctor reads as a URL resolves to: no project file. */
const REMOTE: SandboxedPathResult = { ok: false, reason: 'remote' };
// A synthetic file whose directory is the project root, used as the base for image resolution
// (images resolve relative to the project root + imagesdir, not the folder of the macro's file).
const PROJECT_ROOT = '_root_';

// Strip trailing '/' characters. Linear-time (no regex) to keep it ReDoS-free; equivalent to
// `s.replace(/\/+$/, '')`.
function stripTrailingSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && s[end - 1] === '/') end--;
  return s.slice(0, end);
}

/**
 * The effective `:imagesdir:` (attribute-expanded, trimmed, trailing-slash-free),
 * or `''` when unset. The returned value is still document-relative — it is
 * combined with the target and resolved through the sandbox by the callers.
 *
 * @param attributes - Attribute name (lowercase) → value map.
 * @returns The image base directory, or an empty string.
 */
export function imagesDirectory(attributes: ReadonlyMap<string, string>): string {
  const raw = attributes.get('imagesdir');
  if (raw === undefined) return '';
  return stripTrailingSlashes(substitutePathAttributes(raw, attributes).trim());
}

/**
 * Resolve an `include::` target relative to the including file, after attribute
 * substitution, to a sandboxed project-relative path.
 *
 * @param fromPath - Project-relative path of the including file.
 * @param rawTarget - The raw include target (may contain `{attr}` references).
 * @param attributes - Attribute name (lowercase) → value map.
 * @returns The sandboxed resolution result.
 */
export function resolveIncludeTarget(
  fromPath: string,
  rawTarget: string,
  attributes: ReadonlyMap<string, string>,
): SandboxedPathResult {
  const target = substitutePathAttributes(rawTarget, attributes);
  // Asciidoctor refuses to include a target it reads as a URL (`ch:one.adoc`) instead of reading a file.
  if (readsAsUri(target)) return REMOTE;
  return resolveSandboxedPath(fromPath, target);
}

/**
 * Resolve an `image::`/`image:` target to a sandboxed project-relative path. Per
 * Asciidoctor (https://docs.asciidoctor.org/asciidoc/latest/macros/images-directory/)
 * the resolved location is `imagesdir + target`, relative to the document base
 * directory — the PROJECT ROOT in this model (not the folder of the macro's file; that
 * distinguishes images from includes). Exactly one resolution: `:imagesdir:` prepended
 * when defined, target as-is otherwise. Remote/absolute targets bypass `imagesdir`.
 *
 * @param rawTarget - The raw image target (may contain `{attr}` references).
 * @param attributes - Attribute name (lowercase) → value map (supplies `imagesdir`).
 * @returns The sandboxed resolution result.
 */
export function resolveImageTarget(
  rawTarget: string,
  attributes: ReadonlyMap<string, string>,
): SandboxedPathResult {
  const target = substitutePathAttributes(rawTarget, attributes);
  // Asciidoctor takes a target with a URI scheme (`https:`, `data:`, but also `fig:1.png`) for a URL, and
  // so does it a target joined to an `imagesdir` that is one.
  if (readsAsUri(target)) return REMOTE;
  if (ABSOLUTE_RE.test(target)) return resolveSandboxedPath(PROJECT_ROOT, target);
  const directory = imagesDirectory(attributes);
  const located = directory ? `${directory}/${target}` : target;
  if (readsAsUri(located)) return REMOTE;
  return resolveSandboxedPath(PROJECT_ROOT, located);
}

/**
 * The `image::` target that names `targetPath` under the given attributes: the inverse of
 * {@link resolveImageTarget}. With no `:imagesdir:` the project-relative path is the target; with one,
 * the path is written relative to that directory (with `..` where the image lies outside it), because
 * Asciidoctor prepends `imagesdir` back when it resolves the target.
 *
 * @param targetPath - Project-relative path of the image, without a leading slash.
 * @param attributes - Attribute name (lowercase) → value map (supplies `imagesdir`).
 * @returns The target to write, or null when `imagesdir` names no folder inside the project (a URL,
 *   an absolute path, or one that leaves the project), where no relative target can reach the file.
 */
export function imageTargetFor(targetPath: string, attributes: ReadonlyMap<string, string>): string | null {
  const directory = imagesDirectory(attributes);
  if (!directory) return targetPath;
  if (readsAsUri(directory) || ABSOLUTE_RE.test(directory)) return null;
  // Resolve a placeholder file inside the directory to get the directory's normalized project path.
  const placeholder = resolveSandboxedPath(PROJECT_ROOT, `${directory}/${PROJECT_ROOT}`);
  if (!placeholder.ok) return null;
  return relativeProjectPath(placeholder.path, targetPath);
}
