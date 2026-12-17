/**
 * @file Turns an image address Asciidoctor wrote into the project file it names, and a project file into
 * the address that serves it, so a name is encoded exactly once between the document and the server.
 *
 * Asciidoctor copies an image target into `src` almost as written: it encodes spaces as `%20` and
 * escapes `&` for HTML, and leaves `%`, `#` and `?` alone. Put in front of the image endpoint as it
 * stands, `a#b.png` becomes a fragment, `50%.png` a malformed escape, and `a b.png` reaches the server
 * already encoded. Both the preview and the HTML export read the file's path back first, then encode it.
 */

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
 * Decodes one path segment's percent escapes, the way a browser reads the address. A segment whose
 * escapes are malformed (`50%.png`) holds no escape at all, so it is the name as it stands.
 *
 * @param segment - One segment of the address.
 * @returns The name it stands for.
 */
function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * The project-relative path of the file an image `src` written by Asciidoctor names.
 *
 * @param source - The `src` attribute's value as it appears in the HTML, relative to the image folder.
 * @returns The path, with `/` between folders and without a leading `./`.
 */
export function projectPathOfImageSource(source: string): string {
  const unescaped = source.replaceAll(HTML_ESCAPE, (escape) => HTML_ESCAPES.get(escape) ?? escape);
  return unescaped
    .replace(/^\.\//, '')
    .split('/')
    .map((segment) => decodeSegment(segment))
    .join('/');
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
