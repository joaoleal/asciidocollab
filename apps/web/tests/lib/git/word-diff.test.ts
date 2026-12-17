import {
  createWordDiffMemo,
  diffWords,
  splitWordTokens,
  unionWordRanges,
  WORD_DIFF_MAX_LENGTH,
} from '@/lib/git/word-diff';

/** The text each range covers, with its kind — what a reader sees highlighted. */
function covered(text: string, ranges: ReadonlyArray<{ from: number; to: number; kind: string }>): string[] {
  return ranges.map((range) => `${range.kind}:${text.slice(range.from, range.to)}`);
}

describe('splitWordTokens', () => {
  it('splits into words, runs of whitespace and single punctuation marks that concatenate back to the text', () => {
    const text = 'The café, at 9:30 — open.\n';
    const tokens = splitWordTokens(text);
    expect(tokens.join('')).toBe(text);
    expect(tokens).toEqual(['The', ' ', 'café', ',', ' ', 'at', ' ', '9', ':', '30', ' ', '—', ' ', 'open', '.', '\n']);
  });

  it('returns no tokens for an empty text', () => {
    expect(splitWordTokens('')).toEqual([]);
  });
});

describe('diffWords', () => {
  it('marks only the words that differ within a changed line, on both sides', () => {
    const a = 'The quick brown fox jumps.\n';
    const b = 'The quick red fox leaps.\n';
    const { a: inA, b: inB } = diffWords(a, b);
    expect(covered(a, inA)).toEqual(['changed:brown', 'changed:jumps']);
    expect(covered(b, inB)).toEqual(['changed:red', 'changed:leaps']);
  });

  it('marks words one side added as added, with nothing to mark on the other side', () => {
    const a = 'Open the file.\n';
    const b = 'Open the shared file.\n';
    const { a: inA, b: inB } = diffWords(a, b);
    expect(inA).toEqual([]);
    expect(covered(b, inB)).toEqual(['added:shared ']);
  });

  it('marks across lines in a multi-line region', () => {
    const a = 'one two\nthree four\n';
    const b = 'one 2\nthree four five\n';
    const { a: inA, b: inB } = diffWords(a, b);
    expect(covered(a, inA)).toEqual(['changed:two']);
    expect(covered(b, inB)).toEqual(['changed:2', 'added: five']);
  });

  it('marks nothing when the texts are equal', () => {
    expect(diffWords('same text\n', 'same text\n')).toEqual({ a: [], b: [] });
  });

  it('skips regions too large to diff word by word, so one huge conflict cannot stall typing', () => {
    const huge = 'word '.repeat(WORD_DIFF_MAX_LENGTH / 5 + 1);
    expect(diffWords(huge, `${huge}tail`)).toEqual({ a: [], b: [] });
  });
});

describe('unionWordRanges', () => {
  it('merges overlapping and touching ranges, keeping "added" only where every source said added', () => {
    expect(
      unionWordRanges([
        [
          { from: 0, to: 3, kind: 'changed' },
          { from: 10, to: 12, kind: 'added' },
        ],
        [
          { from: 2, to: 5, kind: 'added' },
          { from: 12, to: 14, kind: 'added' },
          { from: 20, to: 21, kind: 'added' },
        ],
      ]),
    ).toEqual([
      { from: 0, to: 5, kind: 'changed' },
      { from: 10, to: 14, kind: 'added' },
      { from: 20, to: 21, kind: 'added' },
    ]);
  });
});

describe('createWordDiffMemo', () => {
  it('diffs a slot again only when one of its two texts changed', () => {
    const compute = jest.fn(diffWords);
    const memo = createWordDiffMemo(compute);

    const first = memo.diff('region-1', 'the red fox', 'the brown fox');
    expect(first).toEqual(diffWords('the red fox', 'the brown fox'));
    expect(memo.diff('region-1', 'the red fox', 'the brown fox')).toBe(first);
    expect(compute).toHaveBeenCalledTimes(1);

    expect(memo.diff('region-1', 'the red fox', 'the brown cat')).toEqual(diffWords('the red fox', 'the brown cat'));
    expect(compute).toHaveBeenCalledTimes(2);
  });

  it('keeps each slot apart, so two regions with different texts never share a result', () => {
    const compute = jest.fn(diffWords);
    const memo = createWordDiffMemo(compute);
    memo.diff('region-1', 'a b', 'a c');
    memo.diff('region-2', 'x y', 'x z');
    memo.diff('region-1', 'a b', 'a c');
    memo.diff('region-2', 'x y', 'x z');
    expect(compute).toHaveBeenCalledTimes(2);
  });
});
