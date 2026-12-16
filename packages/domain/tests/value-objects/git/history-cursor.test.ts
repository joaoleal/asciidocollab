import { HistoryCursor, HISTORY_CURSOR_MAX_OFFSET } from '../../../src/value-objects/git/history-cursor';
import { ValidationError } from '../../../src/errors/common/validation-error';

const SHA1 = 'a'.repeat(40);
const SHA256 = 'b'.repeat(64);

describe('HistoryCursor', () => {
  test('round-trips an anchor and offset through its token', () => {
    const cursor = HistoryCursor.create(SHA1, 150);

    const parsed = HistoryCursor.parse(cursor.value);

    expect(parsed).not.toBeNull();
    expect(parsed?.anchor).toBe(SHA1);
    expect(parsed?.offset).toBe(150);
    expect(parsed?.equals(cursor)).toBe(true);
  });

  test('accepts a SHA-256 repository anchor', () => {
    expect(HistoryCursor.parse(HistoryCursor.create(SHA256, 0).value)?.anchor).toBe(SHA256);
  });

  test.each([
    ['an abbreviated hash', `${'a'.repeat(7)}.10`],
    ['an upper-case hash', `${'A'.repeat(40)}.10`],
    ['a leading dash (option-shaped)', `-${'a'.repeat(39)}.10`],
    ['an option instead of a hash', '--output=/tmp/x.10'],
    ['a ref name', 'HEAD.10'],
    ['a revision expression', `${SHA1}^.10`],
    ['a negative offset', `${SHA1}.-1`],
    ['a fractional offset', `${SHA1}.1.5`],
    ['a leading-zero offset', `${SHA1}.010`],
    ['an offset past the ceiling', `${SHA1}.${HISTORY_CURSOR_MAX_OFFSET + 1}`],
    ['trailing whitespace', `${SHA1}.10 `],
    ['an embedded newline', `${SHA1}.10\n--all`],
    ['an empty string', ''],
    ['a missing offset', SHA1],
  ])('refuses %s', (_label, token) => {
    expect(HistoryCursor.parse(token)).toBeNull();
  });

  test('accepts the offset ceiling itself', () => {
    expect(HistoryCursor.parse(`${SHA1}.${HISTORY_CURSOR_MAX_OFFSET}`)?.offset).toBe(HISTORY_CURSOR_MAX_OFFSET);
  });

  test('create refuses an anchor that is not a full commit hash', () => {
    expect(() => HistoryCursor.create('--all', 0)).toThrow(ValidationError);
  });

  test('create refuses a negative, fractional or oversized offset', () => {
    expect(() => HistoryCursor.create(SHA1, -1)).toThrow(ValidationError);
    expect(() => HistoryCursor.create(SHA1, 0.5)).toThrow(ValidationError);
    expect(() => HistoryCursor.create(SHA1, HISTORY_CURSOR_MAX_OFFSET + 1)).toThrow(ValidationError);
  });

  test('is not equal to a cursor with a different offset or to a non-cursor', () => {
    const cursor = HistoryCursor.create(SHA1, 1);
    expect(cursor.equals(HistoryCursor.create(SHA1, 2))).toBe(false);
    expect(cursor.equals(cursor.value)).toBe(false);
  });
});
