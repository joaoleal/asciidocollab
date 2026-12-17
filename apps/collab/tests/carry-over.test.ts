import { carryOver, findEdits, holdsChange, type TextEdit } from '../src/carry-over';

/** Applies edits that are in descending order, as the caller of {@link carryOver} does. */
function apply(text: string, edits: readonly TextEdit[]): string {
  return edits.reduce((result, { from, to, insert }) => result.slice(0, from) + insert + result.slice(to), text);
}

function carried(base: string, target: string, live: string): string {
  return apply(live, carryOver(base, target, live));
}

function numbered(word: string): string {
  return Array.from({ length: 20_000 }, (_, line) => `${word} ${line}\n`).join('');
}

describe('carrying a change over into a text that was edited since', () => {
  it.each([
    ['nothing was typed', 'a\nb\n', 'a\nB\n', 'a\nb\n', 'a\nB\n'],
    ['typed on another line', 'one\ntwo\nthree\n', 'ONE\ntwo\nthree\n', 'one\ntwo\nthree typed\n', 'ONE\ntwo\nthree typed\n'],
    ['typed between two changed lines', '1\n2\n3\n4\n5\n', 'A\n2\n3\n4\nE\n', '1\n2\n3 typed\n4\n5\n', 'A\n2\n3 typed\n4\nE\n'],
    ['typed at the end of a line whose words change', 'The old text\n', 'The new text\n', 'The old text typed\n', 'The new text typed\n'],
    ['typed inside a replaced word', 'The oldest text\n', 'The new text\n', 'The oldXest text\n', 'The newX text\n'],
    ['typed in a line that is removed', 'keep\ngone\nend\n', 'keep\nend\n', 'keep\ngone typed\nend\n', 'keep\n typed\nend\n'],
    ['typed at the end, where lines are added', 'a', 'a\nb', 'a typed', 'a typed\nb'],
    ['typed on a new last line, where lines are added', 'a\n', 'a\nb\n', 'a\ntyped', 'a\nb\ntyped'],
    ['removed a line the change leaves alone', 'a\nb\nc\n', 'A\nb\nc\n', 'a\nc\n', 'A\nc\n'],
    ['removed what the change removes', 'a\nb\nc\n', 'a\nc\n', 'a\nc\nd\n', 'a\nc\nd\n'],
    ['made the very same correction', 'teh cat\nend\n', 'the cat\nend\n', 'the cat\nend typed\n', 'the cat\nend typed\n'],
    ['typed into an empty file that gets content', '', 'a\n', 'typed', 'a\ntyped'],
    ['typed into a file that is emptied', 'a\n', '', 'a\ntyped', 'typed'],
    ['has the change already, and more', 'a\n', 'b\n', 'b\n', 'b\n'],
    ['uses characters of two code units', 'a 😀 b\n', 'a 😀 c\n', 'a 😁😀 b\n', 'a 😁😀 c\n'],
  ])('keeps what was typed: %s', (_case, base, target, live, expected) => {
    expect(carried(base, target, live)).toBe(expected);
  });

  it('keeps every character typed and lands every change, wherever the two meet', () => {
    // A small generator with a fixed seed: the same cases on every run.
    let seed = 20_261_217;
    const below = (limit: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((seed / 2_147_483_648) * limit);
    };
    const text = (alphabet: string, length: number): string => Array.from({ length }, () => alphabet[below(alphabet.length)]).join('');
    for (let round = 0; round < 3000; round += 1) {
      const base = text('ab \n', below(30));
      const target = text('ab \n', below(30));
      const at = below(base.length + 1);
      const typed = text('XYZ', 1 + below(6));
      const removed = below(4);
      const live = base.slice(0, at) + typed + base.slice(at + removed);

      expect(apply(base, findEdits(base, target, 'word').toReversed())).toBe(target);
      expect(apply(base, findEdits(base, target, 'character').toReversed())).toBe(target);
      expect(carried(base, target, base)).toBe(target);
      const result = carried(base, target, live);
      expect(result).toContain(typed);
      // What was typed in a removed line stays on a line of its own, so one line break may be left.
      const spot = result.indexOf(typed);
      const around = [result.slice(0, spot) + result.slice(spot + typed.length), result.slice(0, spot) + result.slice(spot + typed.length + 1)];
      if (removed === 0) expect(around).toContain(target);
    }
  });

  it('copes with two long texts that have nothing in common', () => {
    const base = numbered('old');

    expect(carried(base, numbered('new'), `${base}typed`)).toBe(`${numbered('new')}typed`);
  });
});

describe('telling whether a change was made already', () => {
  it('says so only for a text nearer to the changed version', () => {
    expect(holdsChange('a b c\n', 'a X c\n', 'a X c typed\n')).toBe(true);
    expect(holdsChange('a b c\n', 'a X c\n', 'a b c typed\n')).toBe(false);
    expect(holdsChange('a b c\n', 'a X c\n', 'a b c\n')).toBe(false);
  });
});
