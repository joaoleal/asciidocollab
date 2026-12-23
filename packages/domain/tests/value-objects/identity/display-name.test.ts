import { DISPLAY_NAME_MAX_CHARACTERS, displayNameProblem, hasHiddenCharacters } from '../../../src/value-objects/identity/display-name';

describe('displayNameProblem', () => {
  test.each([
    ['a plain name', 'Ada Lovelace'],
    ['accented letters', 'Zoë Brontë'],
    ['an emoji joined by a zero-width joiner', 'Ada 👩‍💻'],
    ['a Persian name with a zero-width non-joiner', 'می‌خواهم'],
    [`exactly ${DISPLAY_NAME_MAX_CHARACTERS} characters, emoji included`, '😺'.repeat(DISPLAY_NAME_MAX_CHARACTERS)],
  ])('accepts %s', (_case, name) => {
    expect(displayNameProblem(name)).toBeNull();
  });

  test.each([
    ['an empty name', ''],
    ['a blank name', '   '],
    ['a name one character too long', 'a'.repeat(DISPLAY_NAME_MAX_CHARACTERS + 1)],
    ['a right-to-left override, which shows "Ada" for "adA"', '\u202EadA'],
    ['a left-to-right isolate', 'Ada\u2066'],
    ['a zero-width space', 'A\u200Bda'],
    ['a byte-order mark', '\uFEFFAda'],
    ['a control character', 'Ada\u0007'],
    ['a line separator', 'Ada\u2028Bob'],
  ])('refuses %s', (_case, name) => {
    expect(displayNameProblem(name)).not.toBeNull();
  });

  test('says which characters are refused', () => {
    expect(displayNameProblem('A\u200Bda')).toBe('Display name cannot contain invisible or text-direction characters');
    expect(hasHiddenCharacters('Ada')).toBe(false);
  });
});
