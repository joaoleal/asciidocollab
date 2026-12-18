/**
 * @file Which `include::` and `image::` targets Asciidoctor takes for a URL rather than a path.
 *
 * Asciidoctor sniffs a target for a URI scheme before it treats it as a path: a letter, then at least
 * one more letter, digit, `.`, `+` or `-`, then `:` (its `UriSniffRx`, the same in Asciidoctor and
 * Asciidoctor.js). Such a target is never joined to `imagesdir` and an include of one is refused as a
 * remote read, so `image::fig:1.png[]` names no project file while `image::./fig:1.png[]` does. A single
 * letter before the colon is a Windows drive, not a scheme.
 */

/** Asciidoctor's `UriSniffRx`: a scheme of two or more characters at the start, then `:`. */
const ASCIIDOCTOR_URI_SNIFF = /^\p{Alphabetic}[\p{Alphabetic}\p{N}.+-]+:/u;

/**
 * The start of a target that a browser, or Asciidoctor, reads as a URI scheme: what a written target must
 * not begin with if it is to stay a path. It adds the one-letter schemes a browser accepts (`a:1.png`
 * as the address of a picture) to Asciidoctor's own sniff.
 */
const SCHEME_LIKE_START = /^\p{Alphabetic}[\p{Alphabetic}\p{N}.+-]*:/u;

/**
 * Whether Asciidoctor reads `target` as a URL instead of a path, so that it neither joins it to
 * `imagesdir` nor includes it as a file.
 *
 * @param target - The macro target, with its attribute references already replaced and nothing decoded.
 * @returns True for a target such as `https://example.org/a.png`, `data:image/png;base64,…` or `fig:1.png`.
 */
export function readsAsUri(target: string): boolean {
  return ASCIIDOCTOR_URI_SNIFF.test(target);
}

/**
 * Whether a written target starts like a URI scheme to Asciidoctor or to a browser reading the address it
 * becomes, and so has to be written from the current folder (`./fig:1.png`) to stay a path.
 *
 * @param target - The target as it would be written.
 * @returns True when a `./` is needed in front of it.
 */
export function startsLikeUriScheme(target: string): boolean {
  return SCHEME_LIKE_START.test(target);
}
