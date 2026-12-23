/**
 * The rules a display name follows wherever a user sets one. A name is shown to other members on carets,
 * in presence lists and beside comments, so it may not carry characters that are invisible or that
 * reorder the text around them: with those, one member could make their name look like another's.
 */

/** The longest display name, in characters. */
export const DISPLAY_NAME_MAX_CHARACTERS = 100;

/**
 * Control, format and line or paragraph separator characters, which draw nothing or reorder text (bidi
 * overrides, zero-width spaces, the byte-order mark). The zero-width joiner and non-joiner stay allowed:
 * emoji sequences and scripts such as Persian need them.
 */
const HIDDEN_CHARACTER = /(?![\u200C\u200D])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/**
 * Tells whether a name carries a character that draws nothing or reorders the text around it.
 *
 * @param name - The display name to check.
 * @returns True when the name has such a character.
 */
export function hasHiddenCharacters(name: string): boolean {
  return HIDDEN_CHARACTER.test(name);
}

/**
 * Checks a display name a user chose.
 *
 * @param name - The display name as entered.
 * @returns What is wrong with it, as a sentence to show the user, or null when it may be used.
 */
export function displayNameProblem(name: string): string | null {
  if (name.trim().length === 0) return 'Display name cannot be empty';
  if ([...name].length > DISPLAY_NAME_MAX_CHARACTERS) {
    return `Display name must be at most ${DISPLAY_NAME_MAX_CHARACTERS} characters`;
  }
  if (hasHiddenCharacters(name)) return 'Display name cannot contain invisible or text-direction characters';
  return null;
}
