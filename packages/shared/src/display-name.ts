/**
 * The display-name rules the browser and the collab server need, mirrored from the domain, which owns
 * them; a parity test in apps/api holds the two together. A display name may not carry characters that
 * are invisible or reorder the text around them, so one member cannot make their name look like another's.
 */

/** The longest display name, in characters. */
export const DISPLAY_NAME_MAX_CHARACTERS = 100;

/**
 * Control, format and line or paragraph separator characters, except the zero-width joiner and non-joiner
 * that emoji sequences and scripts such as Persian need.
 */
const HIDDEN_CHARACTER = /(?![\u200C\u200D])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const HIDDEN_CHARACTERS = new RegExp(HIDDEN_CHARACTER.source, 'gu');

/**
 * Tells whether a name carries a character that draws nothing or reorders the text around it.
 *
 * @param name - The display name to check.
 * @returns True when the name has such a character.
 */
export function displayNameHasHiddenCharacters(name: string): boolean {
  return HIDDEN_CHARACTER.test(name);
}

/**
 * Removes the characters a display name may not carry, for a name stored before the rule existed.
 *
 * @param name - The display name as stored.
 * @returns The name without them.
 */
export function withoutHiddenCharacters(name: string): string {
  return name.replaceAll(HIDDEN_CHARACTERS, '');
}
