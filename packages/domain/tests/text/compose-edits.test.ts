import { composeEdits } from '../../src/text/compose-edits';
import type { TextEdit } from '../../src/text/carry-over';

function apply(text: string, edits: readonly TextEdit[]): string {
  let result = text;
  for (const edit of edits.toSorted((a, b) => b.from - a.from)) result = result.slice(0, edit.from) + edit.insert + result.slice(edit.to);
  return result;
}

describe('composeEdits', () => {
  const cases: { name: string; text: string; first: TextEdit[]; second: TextEdit[] }[] = [
    { name: 'two separate insertions', text: 'hello world', first: [{ from: 5, to: 5, insert: ',' }], second: [{ from: 12, to: 12, insert: '!' }] },
    { name: 'typing one character after another', text: 'ab', first: [{ from: 1, to: 1, insert: 'x' }], second: [{ from: 2, to: 2, insert: 'y' }] },
    { name: 'deleting what was just typed', text: 'abc', first: [{ from: 1, to: 1, insert: 'xyz' }], second: [{ from: 2, to: 3, insert: '' }] },
    { name: 'deleting across typed and original text', text: 'abcdef', first: [{ from: 2, to: 2, insert: 'XY' }], second: [{ from: 1, to: 5, insert: '-' }] },
    { name: 'an edit before an earlier one', text: 'abcdef', first: [{ from: 4, to: 5, insert: 'Q' }], second: [{ from: 0, to: 1, insert: '' }] },
    { name: 'replacing at the start and the end', text: 'abc', first: [{ from: 0, to: 0, insert: '>' }], second: [{ from: 4, to: 4, insert: '<' }] },
    { name: 'several edits each', text: 'one two three four', first: [{ from: 0, to: 3, insert: '1' }, { from: 8, to: 13, insert: '3' }], second: [{ from: 2, to: 5, insert: 'TWO' }, { from: 8, to: 8, insert: ' and' }] },
    { name: 'no edits second', text: 'abc', first: [{ from: 1, to: 2, insert: 'B' }], second: [] },
    { name: 'no edits first', text: 'abc', first: [], second: [{ from: 1, to: 2, insert: 'B' }] },
    { name: 'removing everything typed and the text around it', text: 'abc', first: [{ from: 1, to: 2, insert: 'XYZ' }], second: [{ from: 0, to: 5, insert: '' }] },
  ];

  it.each(cases)('makes one revision that equals $name in a row', ({ text, first, second }) => {
    const composed = composeEdits(first, second);
    expect(apply(text, composed)).toBe(apply(apply(text, first), second));
    for (let index = 1; index < composed.length; index += 1) {
      expect(composed[index].from).toBeGreaterThanOrEqual(composed[index - 1].to);
    }
  });

  it('merges adjacent pieces into one edit', () => {
    expect(composeEdits([{ from: 1, to: 1, insert: 'x' }], [{ from: 2, to: 2, insert: 'y' }])).toEqual([{ from: 1, to: 1, insert: 'xy' }]);
  });
});
