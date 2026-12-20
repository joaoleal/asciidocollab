/** Control characters and text-direction overrides, which make a string read differently from what it holds. */
const UNSAFE_CHARACTERS = /[\p{Cc}\u202A-\u202E\u2066-\u2069]/u;

/**
 * Tells whether a string that will be shown to a person, or matched against paths, holds a control
 * character (C0, DEL or C1) or a text-direction override.
 *
 * @param value - The string an agent or a registration supplied.
 * @returns True when the string holds at least one such character.
 */
export function hasUnsafeCharacters(value: string): boolean {
  return UNSAFE_CHARACTERS.test(value);
}
