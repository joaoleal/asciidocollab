/**
 * What a single file or folder name may hold, wherever it comes from: typed in the app, uploaded, or
 * brought in by a git import or pull. One rule for every source, so a name one of them accepts is never
 * refused by another.
 *
 * Letters of any script, spaces, `@`, brackets, `%`, `#`, `?` and the like are ordinary characters. What
 * is refused is what cannot be stored, shown or passed on safely: a separator, a control character, a
 * character that reorders or hides text on screen, and a name that is no name at all. A name the file
 * system would refuse for its length never comes out of a checkout; {@link exceedsNameLength} refuses
 * one typed or uploaded in the app.
 */

/** The longest name, in UTF-8 bytes, that Linux and macOS file systems store. */
export const MAX_NAME_BYTES = 255;

/** Line and paragraph separators, which break a name onto lines wherever it is shown. */
const LINE_SEPARATORS = /[\u2028\u2029]/;

/**
 * Characters that change the order text is drawn in, so `cod.exe` can show as `exe.doc`, and the
 * replacement character a name gets when its bytes were not valid UTF-8 (such a name cannot be written
 * back to the file it came from).
 */
const DECEPTIVE_CHARACTERS = /[\u202A-\u202E\u2066-\u2069\uFFFD]/;

/**
 * Whether `value` holds a control character: C0 (`\0` to `\x1F`), DEL, or C1 (`\x80` to `\x9F`). They
 * are invisible or move the cursor wherever the name is printed, and NUL ends a name early.
 *
 * @param value - The text to inspect.
 * @returns True when any control character is present.
 */
function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || (code >= 0x7F && code <= 0x9F)) return true;
  }
  return false;
}

/**
 * Explains why `name` cannot name a file or folder, in words a user can act on.
 *
 * @param name - One path segment, without separators.
 * @returns The reason, or null when the name is supported.
 */
export function unsupportedNameReason(name: string): string | null {
  if (name.trim() === '') return 'a name needs at least one visible character';
  if (name === '.' || name === '..') return '"." and ".." name folders, not files';
  if (name.includes('/') || name.includes('\\')) return String.raw`a name cannot hold "/" or "\"`;
  if (!name.isWellFormed()) return 'the name is not valid text';
  if (hasControlCharacter(name) || LINE_SEPARATORS.test(name)) return 'a name cannot hold control characters or line breaks';
  if (DECEPTIVE_CHARACTERS.test(name)) return 'a name cannot hold characters that reverse text direction or replace unreadable ones';
  return null;
}

/**
 * Whether `name` is longer than Linux and macOS file systems store, so writing it would fail.
 *
 * @param name - One path segment.
 * @returns True when the name has more than {@link MAX_NAME_BYTES} UTF-8 bytes.
 */
export function exceedsNameLength(name: string): boolean {
  return new TextEncoder().encode(name).length > MAX_NAME_BYTES;
}
