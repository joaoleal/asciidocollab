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

/** Control characters and every invisible formatting character: zero-width ones, direction marks and overrides, the byte-order mark, the soft hyphen. */
const INVISIBLE_CHARACTERS = /[\p{Cc}\p{Cf}]/u;

/**
 * Tells whether a name that identifies something to a person holds a character the person cannot see.
 * Stricter than `hasUnsafeCharacters`: a zero-width character or a direction mark lets two names that
 * look the same differ, so one agent could pass itself off as another the person already trusts.
 *
 * @param value - The name an agent or a registration supplied.
 * @returns True when the name holds at least one control or invisible formatting character.
 */
export function hasInvisibleCharacters(value: string): boolean {
  return INVISIBLE_CHARACTERS.test(value);
}
