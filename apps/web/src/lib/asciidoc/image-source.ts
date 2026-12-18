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
 * writes decodes once to the target exactly as written.
 */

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

/**
 * A target Asciidoctor leaves as it is: a URL (`scheme://`), a `data:` URI, or a path from the root.
 * It is not joined to `imagesdir`, and the worker passes its address through untouched.
 */
const UNJOINED_TARGET = /^(?:[a-z][a-z0-9.+-]+:\/|data:|[/\\])/i;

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
 * The target to hand Asciidoctor in place of an image target whose path does not decode, so the address
 * it writes reads back to the path as written. Asciidoctor only encodes spaces, so the address of such a
 * target cannot tell a space from a literal `%20`. With every `%` escaped as `%25` the address decodes
 * once to exactly the folder and target, which the sandbox then reads as the editor reads the target:
 * as written, refused when it holds an escape.
 *
 * @param target - The macro target, as Asciidoctor holds it (attribute references already replaced).
 * @param imagesDirectory - The `imagesdir` in effect at the macro, or null when none is set.
 * @returns Null when Asciidoctor's own address reads back unambiguously; otherwise the folder and the
 *   target joined, with `%` escaped, to be given to Asciidoctor with no `imagesdir` of its own.
 */
export function unambiguousImageTarget(target: string, imagesDirectory: string | null): string | null {
  if (UNJOINED_TARGET.test(target)) return null;
  const directory = imagesDirectory ?? '';
  if (UNJOINED_TARGET.test(directory)) return null;
  const joined = directory === '' ? target : `${directory}${directory.endsWith('/') ? '' : '/'}${target}`;
  return decodes(joined) ? null : joined.replaceAll('%', '%25');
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
