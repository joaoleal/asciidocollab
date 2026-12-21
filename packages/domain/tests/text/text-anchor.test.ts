import { changedRegions, rangeOfLines, resolveTextAnchor } from '../../src/text';

const TEXT = 'one\ntwo\n\nfour';
const at = (range: { from: number; to: number } | null, text = TEXT): string | null =>
  range === null ? null : text.slice(range.from, range.to);
const noSections = (): never => {
  throw new Error('sections are not needed');
};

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

describe('resolveTextAnchor', () => {
  it('finds lines and the n-th occurrence of a passage', () => {
    expect(resolveTextAnchor('a b a b', { kind: 'occurrence', text: 'a', n: 2 }, noSections)).toEqual({ from: 4, to: 5 });
    expect(resolveTextAnchor('a b', { kind: 'occurrence', text: 'a', n: 2 }, noSections)).toBeNull();
    expect(resolveTextAnchor('a b', { kind: 'occurrence', text: '', n: 1 }, noSections)).toBeNull();
    expect(at(resolveTextAnchor(TEXT, { kind: 'lines', from: 2, to: 2 }, noSections))).toBe('two');
  });

  it('finds a section by its id', () => {
    expect(at(resolveTextAnchor(TEXT, { kind: 'section', id: '_two' }, twoSections))).toBe('two\n');
    expect(resolveTextAnchor(TEXT, { kind: 'section', id: '_other' }, twoSections)).toBeNull();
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
