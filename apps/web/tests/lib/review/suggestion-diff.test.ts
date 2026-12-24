import {
  CHANGE_BLOCK_LINES,
  changeOf,
  countLines,
  createBlockDiff,
  describeSize,
  diffPieces,
  isLongChange,
} from '@/lib/review/suggestion-diff';
import * as wordDiff from '@/lib/git/word-diff';

/** Numbered lines. */
function numbered(count: number, word = 'line'): string {
  return Array.from({ length: count }, (_, index) => `${word} ${index}\n`).join('');
}

describe('the size of a change', () => {
  it('counts lines without a further one after the last break', () => {
    expect([countLines(''), countLines('a'), countLines('a\n'), countLines('a\nb')]).toEqual([0, 1, 1, 2]);
  });

  it('is long above three lines on either side', () => {
    expect(isLongChange({ before: 'a\nb\nc', after: 'x' })).toBe(false);
    expect(isLongChange({ before: 'a\nb\nc\nd', after: '' })).toBe(true);
    expect(isLongChange({ before: '', after: 'a\nb\nc\nd' })).toBe(true);
  });

  it('is said in words', () => {
    expect(describeSize({ before: 'a', after: 'b\nc' })).toBe('Replaces 1 line with 2');
    expect(describeSize({ before: 'a\nb', after: '' })).toBe('Deletes 2 lines');
    expect(describeSize({ before: '', after: 'a' })).toBe('Adds 1 line');
  });

  it('reads a deletion as a change to nothing', () => {
    expect(changeOf({ expected: { untrusted: true, text: 'old' }, text: null })).toEqual({ before: 'old', after: '' });
  });
});

describe('diffPieces', () => {
  it('shows only the words that differ', () => {
    expect(diffPieces({ before: 'The old text.', after: 'The new text.' })).toEqual([
      { kind: 'same', text: 'The ' },
      { kind: 'removed', text: 'old' },
      { kind: 'added', text: 'new' },
      { kind: 'same', text: ' text.' },
    ]);
  });

  it.each([
    ['one two three', 'zero one three four'],
    ['', 'new'],
    ['old', ''],
    ['a b c d e', 'e d c b a'],
    ['same', 'same'],
  ])('rebuilds both texts of %j to %j', (before, after) => {
    const pieces = diffPieces({ before, after });
    expect(pieces.filter(({ kind }) => kind !== 'added').map(({ text }) => text).join('')).toBe(before);
    expect(pieces.filter(({ kind }) => kind !== 'removed').map(({ text }) => text).join('')).toBe(after);
  });

  it('shows a text mostly rewritten as the whole old one, then the whole new one', () => {
    const before = 'You can install the package with the old command.';
    const after = 'Run the installer and follow the steps on the screen.';
    expect(diffPieces({ before, after })).toEqual([
      { kind: 'removed', text: before },
      { kind: 'added', text: after },
    ]);
  });

  it('keeps showing single words where text is only added or only taken out', () => {
    expect(diffPieces({ before: 'one', after: 'one two three four' }).at(-1)).toEqual({ kind: 'added', text: ' two three four' });
    expect(diffPieces({ before: '', after: 'new' })).toEqual([{ kind: 'added', text: 'new' }]);
  });

  it('shows a change too long to compare as one text for another', () => {
    const before = 'a '.repeat(15_000);
    expect(diffPieces({ before, after: 'b' }).map(({ kind }) => kind)).toEqual(['removed', 'added']);
  });
});

describe('createBlockDiff', () => {
  it('compares words only for the blocks asked about, and a stretch once', () => {
    const spy = jest.spyOn(wordDiff, 'diffWords');
    const before = numbered(CHANGE_BLOCK_LINES * 3);
    const after = before.replace('line 1\n', 'row 1\n').replace(`line ${CHANGE_BLOCK_LINES + 1}\n`, `row ${CHANGE_BLOCK_LINES + 1}\n`);
    const diff = createBlockDiff({ before, after });
    expect(diff.blocks.after).toHaveLength(3);
    expect(spy).not.toHaveBeenCalled();

    const first = diff.changedWords('after', 0);
    expect(first.map(({ from, to }) => diff.blocks.after[0]?.text.slice(from, to))).toEqual(['row']);
    expect(diff.changedWords('before', 0)).toHaveLength(1);
    expect(spy).toHaveBeenCalledTimes(1);

    expect(diff.changedWords('after', 1)).toHaveLength(1);
    expect(diff.changedWords('after', 2)).toEqual([]);
    expect(diff.changedWords('after', 9)).toEqual([]);
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockRestore();
  });

  it('marks added lines throughout, across blocks', () => {
    const after = numbered(CHANGE_BLOCK_LINES + 5);
    const diff = createBlockDiff({ before: '', after });
    expect(diff.changedWords('after', 0)).toEqual([{ from: 0, to: diff.blocks.after[0]?.text.length }]);
    expect(diff.changedWords('after', 1)).toEqual([{ from: 0, to: diff.blocks.after[1]?.text.length }]);
    expect(diff.blocks.before).toEqual([]);
  });

  it('does not align texts with thousands of lines', () => {
    const diff = createBlockDiff({ before: numbered(3000), after: numbered(3000, 'row') });
    const block = diff.blocks.after[0];
    expect(diff.changedWords('after', 0)).toEqual([{ from: 0, to: block?.text.length }]);
  });
});
