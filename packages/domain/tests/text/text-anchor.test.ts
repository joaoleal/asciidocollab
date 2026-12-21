import { changedRegions, TextPlaces } from '../../src/text';

const TEXT = 'one\ntwo\n\nfour';
const at = (range: { from: number; to: number } | null, text = TEXT): string | null =>
  range === null ? null : text.slice(range.from, range.to);
const noSections = (): never => {
  throw new Error('sections are not needed');
};
const rangeOfLines = (text: string, first: number, last: number) => new TextPlaces(text, noSections).resolve({ kind: 'lines', from: first, to: last });

/** The sections of `TEXT`. */
const twoSections = () => [
  { id: null, lines: { from: 1, to: 1 } },
  { id: '_two', lines: { from: 2, to: 3 } },
];

/** Puts regions into a text, last one first so that the earlier ones keep their place. */
function apply(before: string, regions: ReturnType<typeof changedRegions>): string {
  let text = before;
  for (const { from, to, insert } of regions.toReversed()) text = text.slice(0, from) + insert + text.slice(to);
  return text;
}

describe('rangeOfLines', () => {
  it.each([
    [1, 1, 'one'],
    [1, 2, 'one\ntwo'],
    [3, 3, ''],
    [2, 4, 'two\n\nfour'],
    [4, 4, 'four'],
  ])('covers lines %i to %i without the last line break', (first, last, expected) => {
    expect(at(rangeOfLines(TEXT, first, last))).toBe(expected);
  });

  it.each([
    [0, 1],
    [3, 2],
    [4, 5],
    [5, 5],
  ])('finds nothing for lines %i to %i', (first, last) => {
    expect(rangeOfLines(TEXT, first, last)).toBeNull();
  });

  it('counts the empty line after a final line break, and the one line of an empty text', () => {
    expect(rangeOfLines('a\n', 2, 2)).toEqual({ from: 2, to: 2 });
    expect(rangeOfLines('a\n', 3, 3)).toBeNull();
    expect(rangeOfLines('', 1, 1)).toEqual({ from: 0, to: 0 });
    expect(rangeOfLines('', 1, 2)).toBeNull();
  });
});

describe('TextPlaces', () => {
  it('finds lines and the n-th occurrence of a passage', () => {
    expect(new TextPlaces('a b a b', noSections).resolve({ kind: 'occurrence', text: 'a', n: 2 })).toEqual({ from: 4, to: 5 });
    expect(new TextPlaces('a b', noSections).resolve({ kind: 'occurrence', text: 'a', n: 2 })).toBeNull();
    expect(new TextPlaces('a b', noSections).resolve({ kind: 'occurrence', text: '', n: 1 })).toBeNull();
    expect(at(new TextPlaces(TEXT, noSections).resolve({ kind: 'lines', from: 2, to: 2 }))).toBe('two');
  });

  it('counts occurrences that do not overlap, whatever the passage repeats', () => {
    const find = (text: string, passage: string, n: number) => new TextPlaces(text, noSections).resolve({ kind: 'occurrence', text: passage, n });
    expect(find('aaaa', 'aa', 2)).toEqual({ from: 2, to: 4 });
    expect(find('aaaa', 'aa', 3)).toBeNull();
    expect(find('abcabdabcabcabd', 'abcabd', 2)).toEqual({ from: 9, to: 15 });
    expect(find('aabaabaaab', 'aabaaab', 1)).toEqual({ from: 3, to: 10 });
  });

  it('finds a section by its id, listing the sections once for every anchor', () => {
    const list = jest.fn(twoSections);
    const places = new TextPlaces(TEXT, list);
    expect(at(places.resolve({ kind: 'section', id: '_two' }))).toBe('two\n');
    expect(places.resolve({ kind: 'section', id: '_other' })).toBeNull();
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('tells the line of a character', () => {
    const places = new TextPlaces(TEXT, noSections);
    expect([0, 3, 4, 8, 9, 13].map((offset) => places.lineAt(offset))).toEqual([1, 1, 2, 3, 4, 4]);
    expect(new TextPlaces('', noSections).lineAt(0)).toBe(1);
  });

  it('looks for an occurrence in time that grows with the text, not with the passage or the number asked for', () => {
    const reads = jest.spyOn(String.prototype, 'charCodeAt');
    try {
      const text = 'a'.repeat(20_000);
      const places = new TextPlaces(text, noSections);
      expect(places.resolve({ kind: 'occurrence', text: `b${'a'.repeat(4000)}`, n: 1 })).toBeNull();
      expect(reads.mock.calls.length).toBeLessThan(5 * text.length);
      reads.mockClear();
      expect(places.resolve({ kind: 'occurrence', text: 'aa', n: Number.MAX_SAFE_INTEGER })).toBeNull();
      expect(reads).not.toHaveBeenCalled();
    } finally {
      reads.mockRestore();
    }
  });

  it('reads the line breaks of the text once, however many lines are asked for', () => {
    const searches = jest.spyOn(String.prototype, 'indexOf');
    try {
      const places = new TextPlaces('x\n'.repeat(1000), noSections);
      for (let line = 1; line <= 500; line += 1) places.resolve({ kind: 'lines', from: line, to: line + 1 });
      expect(searches.mock.calls.length).toBeLessThan(1100);
    } finally {
      searches.mockRestore();
    }
  });
});

describe('changedRegions', () => {
  it('finds one region per separated change, which together make the whole', () => {
    const before = 'a\nkeep\nb\nkeep too\nc\n';
    const after = 'A\nkeep\nb\nkeep too\nC\nd\n';
    const regions = changedRegions(before, after);
    expect(regions).toEqual([
      { from: 0, to: 2, insert: 'A\n' },
      { from: 18, to: 20, insert: 'C\nd\n' },
    ]);
    expect(apply(before, regions)).toBe(after);
  });

  it('keeps a rewritten passage of several paragraphs as one region', () => {
    const before = 'first\n\nsecond\n\nthird';
    const after = 'FIRST\n\nSECOND\n\nTHIRD';
    expect(changedRegions(before, after)).toEqual([{ from: 0, to: before.length, insert: after }]);
  });

  it('finds an insertion as an empty region and a deletion as one without text', () => {
    expect(changedRegions('a\nb\n', 'a\nnew\nb\n')).toEqual([{ from: 2, to: 2, insert: 'new\n' }]);
    expect(changedRegions('a\nb\nc\n', 'a\nc\n')).toEqual([{ from: 2, to: 4, insert: '' }]);
    expect(changedRegions('', 'x')).toEqual([{ from: 0, to: 0, insert: 'x' }]);
  });

  it('finds nothing between two equal texts', () => {
    expect(changedRegions('a\nb', 'a\nb')).toEqual([]);
  });
});
