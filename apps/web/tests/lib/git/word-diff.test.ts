import {
  createWordDiffMemo,
  diffDocuments,
  diffWords,
  splitWordTokens,
  subtractWordRanges,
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
    expect(covered(a, inA)).toEqual(['removed:brown', 'removed:jumps']);
    expect(covered(b, inB)).toEqual(['added:red', 'added:leaps']);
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
    expect(covered(a, inA)).toEqual(['removed:two']);
    expect(covered(b, inB)).toEqual(['added:2', 'added: five']);
  });

  it('marks nothing when the texts are equal', () => {
    expect(diffWords('same text\n', 'same text\n')).toEqual({ a: [], b: [] });
  });

  it('skips regions too large to diff word by word, so one huge conflict cannot stall typing', () => {
    const huge = 'word '.repeat(WORD_DIFF_MAX_LENGTH / 5 + 1);
    expect(diffWords(huge, `${huge}tail`)).toEqual({ a: [], b: [] });
  });
});

/** The pieces of both texts each change covers. */
function pieces(a: string, b: string): Array<[string, string]> {
  return diffDocuments(a, b).map((change) => [a.slice(change.fromA, change.toA), b.slice(change.fromB, change.toB)]);
}

describe('diffDocuments', () => {
  it('marks the same words in a whole document as the word diff marks in one region', () => {
    expect(pieces('same\nThe quick brown fox.\nend\n', 'same\nThe quick red fox.\nend\nmore\n')).toEqual([
      ['brown', 'red'],
      ['', 'more\n'],
    ]);
  });

  it('finds nothing between equal documents', () => {
    expect(diffDocuments('same\n', 'same\n')).toEqual([]);
  });

  it('counts a rewritten stretch too large for a word diff as changed throughout', () => {
    const before = 'old words\n'.repeat(WORD_DIFF_MAX_LENGTH / 10);
    const after = 'new words\n'.repeat(WORD_DIFF_MAX_LENGTH / 10);
    expect(pieces(before, after)).toEqual([[before, after]]);
  });
});

const removed = (from: number, to: number) => ({ from, to, kind: 'removed' as const });
const added = (from: number, to: number) => ({ from, to, kind: 'added' as const });

describe('unionWordRanges', () => {
  it('merges overlapping and touching ranges', () => {
    expect(unionWordRanges([[removed(0, 3), removed(10, 12)], [removed(2, 5), removed(12, 14), removed(20, 21)]])).toEqual([
      removed(0, 5),
      removed(10, 14),
      removed(20, 21),
    ]);
  });
});

describe('subtractWordRanges', () => {
  it('keeps only the pieces no other range covers', () => {
    expect(subtractWordRanges([removed(0, 10), removed(20, 25)], [added(2, 4), added(8, 22), added(30, 40)])).toEqual([
      removed(0, 2),
      removed(4, 8),
      removed(22, 25),
    ]);
    expect(subtractWordRanges([removed(3, 5)], [added(0, 9)])).toEqual([]);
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
