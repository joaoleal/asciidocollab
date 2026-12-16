import { isCommitHash } from '../../../src/value-objects/git/commit-hash';

describe('isCommitHash', () => {
  test.each([
    ['a full SHA-1 hash', 'a94a8fe5ccb19ba61c4c0873d391e987982fbbd3'],
    ['a full SHA-256 hash', 'b'.repeat(64)],
    ['an abbreviated hash', 'a94a8fe'],
    ['an upper-case hash', 'A94A8FE5'],
  ])('accepts %s', (_label, value) => {
    expect(isCommitHash(value)).toBe(true);
  });

  test.each([
    ['an empty string', ''],
    ['a hash shorter than seven characters', 'a94a8f'],
    ['a hash longer than 64 characters', 'c'.repeat(65)],
    ['a revision expression', 'HEAD~1'],
    ['a parent suffix', 'a94a8fe^'],
    ['an option-looking value', '--output=/tmp/x'],
    ['a branch name', 'main'],
  ])('refuses %s', (_label, value) => {
    expect(isCommitHash(value)).toBe(false);
  });
});
