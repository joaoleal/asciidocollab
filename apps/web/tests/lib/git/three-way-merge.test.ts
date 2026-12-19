import {
  computeThreeWayMerge,
  diffLineUnits,
  hunkReplacement,
  initialResultText,
  mapLine,
  nextConflictIndex,
  rangeToLineSpan,
  resultHunkStatus,
  sideHunkStatus,
  splitLineUnits,
  type MergeHunk,
} from '@/lib/git/three-way-merge';

/** Joins lines with a trailing newline each — the usual shape of a text file. */
function file(...lines: string[]): string {
  return lines.map((line) => `${line}\n`).join('');
}

function slice(text: string, range: { from: number; to: number }): string {
  return text.slice(range.from, range.to);
}

describe('splitLineUnits', () => {
  it('keeps each line terminator with its line so the units concatenate back to the exact text', () => {
    expect(splitLineUnits('a\nb\n')).toEqual(['a\n', 'b\n']);
    expect(splitLineUnits('a\nb')).toEqual(['a\n', 'b']);
    expect(splitLineUnits('\n\n')).toEqual(['\n', '\n']);
  });

  it('returns no units for an empty text', () => {
    expect(splitLineUnits('')).toEqual([]);
  });
});

describe('diffLineUnits', () => {
  it('reports an unchanged pair as no changes', () => {
    expect(diffLineUnits(['a\n', 'b\n'], ['a\n', 'b\n'])).toEqual([]);
  });

  it('reports a replaced line in unit indexes on both sides', () => {
    expect(diffLineUnits(['a\n', 'b\n', 'c\n'], ['a\n', 'B\n', 'c\n'])).toEqual([
      { fromA: 1, toA: 2, fromB: 1, toB: 2 },
    ]);
  });

  it('reports insertions and deletions as empty ranges on the other side', () => {
    expect(diffLineUnits(['a\n', 'c\n'], ['a\n', 'b\n', 'c\n'])).toEqual([{ fromA: 1, toA: 1, fromB: 1, toB: 2 }]);
    expect(diffLineUnits(['a\n', 'b\n', 'c\n'], ['a\n', 'c\n'])).toEqual([{ fromA: 1, toA: 2, fromB: 1, toB: 1 }]);
  });

  it('treats lines as atomic, never matching a partial line', () => {
    const changes = diffLineUnits(['hello world\n'], ['hello there\n']);
    expect(changes).toEqual([{ fromA: 0, toA: 1, fromB: 0, toB: 1 }]);
  });

  it('still produces a correct (whole-range) change when there are too many distinct lines to encode', () => {
    const a = Array.from({ length: 70_000 }, (_, index) => `a${index}\n`);
    const b = [...a.slice(0, -1), 'changed\n'];
    const changes = diffLineUnits(a, b);
    expect(changes).toHaveLength(1);
    const [change] = changes;
    // Whatever the granularity, applying the change must turn a into b.
    expect([...a.slice(0, change.fromA), ...b.slice(change.fromB, change.toB), ...a.slice(change.toA)]).toEqual(b);
  });
});

describe('computeThreeWayMerge', () => {
  it('returns the common text with no hunks when nothing changed', () => {
    const text = file('a', 'b');
    expect(computeThreeWayMerge(text, text, text)).toEqual({ result: text, hunks: [] });
  });

  it('applies a change made only on our side and records it as a non-conflicting hunk', () => {
    const merge = computeThreeWayMerge(file('a', 'b', 'c'), file('a', 'B', 'c'), file('a', 'b', 'c'));
    expect(merge.result).toBe(file('a', 'B', 'c'));
    expect(merge.hunks).toHaveLength(1);
    expect(merge.hunks[0].kind).toBe('ours');
    expect(slice(merge.result, merge.hunks[0].result)).toBe('B\n');
  });

  it('applies a change made only on their side', () => {
    const merge = computeThreeWayMerge(file('a', 'b', 'c'), file('a', 'b', 'c'), file('a', 'b', 'C'));
    expect(merge.result).toBe(file('a', 'b', 'C'));
    expect(merge.hunks.map((hunk) => hunk.kind)).toEqual(['theirs']);
  });

  it('applies non-overlapping changes from both sides at once', () => {
    const base = file('1', '2', '3', '4', '5');
    const merge = computeThreeWayMerge(base, file('one', '2', '3', '4', '5'), file('1', '2', '3', '4', 'five'));
    expect(merge.result).toBe(file('one', '2', '3', '4', 'five'));
    expect(merge.hunks.map((hunk) => hunk.kind)).toEqual(['ours', 'theirs']);
  });

  it('applies an identical change made on both sides once, as a non-conflicting hunk', () => {
    const merge = computeThreeWayMerge(file('a', 'b'), file('a', 'X'), file('a', 'X'));
    expect(merge.result).toBe(file('a', 'X'));
    expect(merge.hunks.map((hunk) => hunk.kind)).toEqual(['both']);
  });

  it('leaves the base text in the result for a true conflict and records both sides', () => {
    const merge = computeThreeWayMerge(file('a', 'b', 'c'), file('a', 'ours', 'c'), file('a', 'theirs', 'c'));
    expect(merge.result).toBe(file('a', 'b', 'c'));
    const [hunk] = merge.hunks;
    expect(hunk.kind).toBe('conflict');
    expect(hunk.baseText).toBe('b\n');
    expect(hunk.oursText).toBe('ours\n');
    expect(hunk.theirsText).toBe('theirs\n');
    expect(slice(merge.result, hunk.result)).toBe('b\n');
  });

  it('records each side range in that side document', () => {
    const ours = file('a', 'ours 1', 'ours 2', 'c');
    const theirs = file('a', 'theirs', 'c');
    const merge = computeThreeWayMerge(file('a', 'b', 'c'), ours, theirs);
    const [hunk] = merge.hunks;
    expect(slice(ours, hunk.ours)).toBe('ours 1\nours 2\n');
    expect(slice(theirs, hunk.theirs)).toBe('theirs\n');
  });

  it('treats changes to adjacent lines as one conflict, as git does', () => {
    const merge = computeThreeWayMerge(file('a', 'b', 'c', 'd'), file('a', 'B', 'c', 'd'), file('a', 'b', 'C', 'd'));
    expect(merge.hunks.map((hunk) => hunk.kind)).toEqual(['conflict']);
    expect(merge.hunks[0].oursText).toBe('B\nc\n');
    expect(merge.hunks[0].theirsText).toBe('b\nC\n');
    expect(merge.hunks[0].baseText).toBe('b\nc\n');
  });

  it('widens an overlapping cluster so each side shows its full version of the region', () => {
    const base = file('1', '2', '3', '4', '5');
    const ours = file('1', 'two', 'three', '4', '5');
    const theirs = file('1', '2', 'THREE', 'FOUR', '5');
    const merge = computeThreeWayMerge(base, ours, theirs);
    expect(merge.hunks).toHaveLength(1);
    const [hunk] = merge.hunks;
    expect(hunk.baseText).toBe('2\n3\n4\n');
    expect(hunk.oursText).toBe('two\nthree\n4\n');
    expect(hunk.theirsText).toBe('2\nTHREE\nFOUR\n');
  });

  it('keeps result ranges pointing at the right text when earlier hunks change the length', () => {
    const base = file('a', 'b', 'c', 'd', 'e');
    const ours = file('a', 'inserted 1', 'inserted 2', 'b', 'c', 'D-ours', 'e');
    const theirs = file('a', 'b', 'c', 'D-theirs', 'e');
    const merge = computeThreeWayMerge(base, ours, theirs);
    expect(merge.hunks.map((hunk) => hunk.kind)).toEqual(['ours', 'conflict']);
    expect(slice(merge.result, merge.hunks[0].result)).toBe('inserted 1\ninserted 2\n');
    expect(slice(merge.result, merge.hunks[1].result)).toBe('d\n');
    expect(slice(ours, merge.hunks[1].ours)).toBe('D-ours\n');
    expect(slice(theirs, merge.hunks[1].theirs)).toBe('D-theirs\n');
  });

  it('handles a deletion on one side as an empty side range', () => {
    const merge = computeThreeWayMerge(file('a', 'b', 'c'), file('a', 'c'), file('a', 'b', 'c'));
    expect(merge.result).toBe(file('a', 'c'));
    const [hunk] = merge.hunks;
    expect(hunk.kind).toBe('ours');
    expect(hunk.result.from).toBe(hunk.result.to);
    expect(hunk.theirsText).toBe('b\n');
  });

  it('distinguishes a missing final newline as a changed last line', () => {
    const merge = computeThreeWayMerge('a\nb\n', 'a\nb', 'a\nb\n');
    expect(merge.result).toBe('a\nb');
    expect(merge.hunks.map((hunk) => hunk.kind)).toEqual(['ours']);
  });

  it('appends lines after a last line that had no final newline', () => {
    const merge = computeThreeWayMerge('a', 'a', 'a\nb');
    expect(merge.result).toBe('a\nb');
  });

  it('treats every difference as a conflict when there is no merge base (both sides added the file)', () => {
    const merge = computeThreeWayMerge(null, file('same', 'ours only', 'end'), file('same', 'end'));
    expect(merge.result).toBe(file('same', 'end'));
    expect(merge.hunks).toHaveLength(1);
    const [hunk] = merge.hunks;
    expect(hunk.kind).toBe('conflict');
    expect(hunk.baseText).toBe('');
    expect(hunk.oursText).toBe('ours only\n');
    expect(hunk.theirsText).toBe('');
  });

  it('keeps hunks in document order with no overlapping result ranges', () => {
    const base = file('1', '2', '3', '4', '5', '6', '7', '8', '9');
    const ours = file('1', 'two', '3', '4', 'five', '6', '7', '8', '9');
    const theirs = file('1', '2', '3', '4', 'FIVE', '6', '7', '8', 'NINE');
    const merge = computeThreeWayMerge(base, ours, theirs);
    expect(merge.hunks.map((hunk) => hunk.kind)).toEqual(['ours', 'conflict', 'theirs']);
    for (let index = 1; index < merge.hunks.length; index++) {
      expect(merge.hunks[index].result.from).toBeGreaterThan(merge.hunks[index - 1].result.to);
    }
  });
});

describe('initialResultText', () => {
  const hunk: MergeHunk = {
    kind: 'conflict',
    base: { from: 0, to: 0 },
    ours: { from: 0, to: 0 },
    theirs: { from: 0, to: 0 },
    result: { from: 0, to: 0 },
    baseText: 'base\n',
    oursText: 'ours\n',
    theirsText: 'theirs\n',
  };

  it('is the base for a conflict, and the changed side otherwise', () => {
    expect(initialResultText(hunk)).toBe('base\n');
    expect(initialResultText({ ...hunk, kind: 'ours' })).toBe('ours\n');
    expect(initialResultText({ ...hunk, kind: 'theirs' })).toBe('theirs\n');
    expect(initialResultText({ ...hunk, kind: 'both' })).toBe('ours\n');
  });
});

describe('hunkReplacement', () => {
  const hunk = { oursText: 'ours\n', theirsText: 'theirs\n' };

  it('takes one side whole', () => {
    expect(hunkReplacement(hunk, 'ours')).toBe('ours\n');
    expect(hunkReplacement(hunk, 'theirs')).toBe('theirs\n');
  });

  it('concatenates both sides in the requested order', () => {
    expect(hunkReplacement(hunk, 'ours-then-theirs')).toBe('ours\ntheirs\n');
    expect(hunkReplacement(hunk, 'theirs-then-ours')).toBe('theirs\nours\n');
  });

  it('inserts a line break between sides when the first has no final newline', () => {
    expect(hunkReplacement({ oursText: 'ours', theirsText: 'theirs' }, 'ours-then-theirs')).toBe('ours\ntheirs');
  });

  it('adds nothing extra when one side is empty', () => {
    expect(hunkReplacement({ oursText: '', theirsText: 'theirs' }, 'ours-then-theirs')).toBe('theirs');
    expect(hunkReplacement({ oursText: 'ours', theirsText: '' }, 'ours-then-theirs')).toBe('ours');
  });
});

/** A minimal line lookup over a plain string, with the same 1-based contract as CodeMirror's `Text`. */
function lookup(text: string) {
  return {
    lineAt(position: number) {
      const before = text.slice(0, position);
      const number = before.split('\n').length;
      const from = before.lastIndexOf('\n') + 1;
      return { number, from };
    },
  };
}

describe('rangeToLineSpan', () => {
  it('maps a whole-line range to a 0-based, half-open line span', () => {
    const text = file('a', 'b', 'c');
    expect(rangeToLineSpan(lookup(text), { from: 2, to: 4 })).toEqual({ from: 1, to: 2 });
  });

  it('maps an empty range to an empty span at its line', () => {
    const text = file('a', 'b', 'c');
    expect(rangeToLineSpan(lookup(text), { from: 2, to: 2 })).toEqual({ from: 1, to: 1 });
  });

  it('counts a range that ends inside a line (no final newline) as covering that line', () => {
    expect(rangeToLineSpan(lookup('a\nb'), { from: 2, to: 3 })).toEqual({ from: 1, to: 2 });
  });
});

describe('mapLine', () => {
  const segments = [
    { a: { from: 2, to: 4 }, b: { from: 2, to: 8 } },
    { a: { from: 10, to: 10 }, b: { from: 14, to: 16 } },
  ];

  it('maps lines before any changed region one to one', () => {
    expect(mapLine([], 7)).toBe(7);
    expect(mapLine(segments, 1)).toBe(1);
  });

  it('interpolates inside a changed region', () => {
    expect(mapLine(segments, 2)).toBe(2);
    expect(mapLine(segments, 3)).toBe(5);
  });

  it('shifts lines after a changed region by its size difference', () => {
    expect(mapLine(segments, 5)).toBe(9);
    expect(mapLine(segments, 11)).toBe(17);
  });

  it('maps the line right after a source-side insertion point past the inserted lines', () => {
    expect(mapLine(segments, 10)).toBe(16);
  });
});

describe('nextConflictIndex', () => {
  const states = [
    { kind: 'conflict' as const, resolved: false },
    { kind: 'ours' as const, resolved: true },
    { kind: 'conflict' as const, resolved: true },
    { kind: 'conflict' as const, resolved: false },
  ];

  it('moves to the next unresolved conflict, skipping resolved ones and plain changes', () => {
    expect(nextConflictIndex(states, 0, 1)).toBe(3);
  });

  it('wraps around in both directions', () => {
    expect(nextConflictIndex(states, 3, 1)).toBe(0);
    expect(nextConflictIndex(states, 0, -1)).toBe(3);
  });

  it('starts from the first (or last) when nothing is selected', () => {
    expect(nextConflictIndex(states, null, 1)).toBe(0);
    expect(nextConflictIndex(states, null, -1)).toBe(3);
  });

  it('returns null when no conflict is unresolved', () => {
    expect(nextConflictIndex([{ kind: 'conflict', resolved: true }], null, 1)).toBeNull();
  });
});

/** Small deterministic PRNG so a failure reproduces exactly. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

function mutate(lines: string[], next: () => number, tag: string): string[] {
  const out: string[] = [];
  for (const line of lines) {
    const roll = next();
    if (roll < 0.1) continue;
    if (roll < 0.2) out.push(`${tag}-${line}`);
    else out.push(line);
    if (next() < 0.08) out.push(`${tag}-new`);
  }
  return out;
}

/** Replaces every hunk's result region, last first so earlier ranges stay valid. */
function settle(merge: ReturnType<typeof computeThreeWayMerge>, pick: (hunk: MergeHunk) => string): string {
  let text = merge.result;
  for (const hunk of merge.hunks.toReversed()) {
    text = text.slice(0, hunk.result.from) + pick(hunk) + text.slice(hunk.result.to);
  }
  return text;
}

describe('computeThreeWayMerge invariants over generated edits', () => {
  it('reproduces either side exactly when every hunk takes that side', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const next = random(seed);
      const baseLines = Array.from({ length: 1 + Math.floor(next() * 25) }, (_, index) => `line ${index % 7}`);
      const base = file(...baseLines);
      const ours = file(...mutate(baseLines, next, 'o'));
      const theirs = next() < 0.5 ? file(...mutate(baseLines, next, 't')) : file(...mutate(baseLines, next, 't')).trimEnd();
      const merge = computeThreeWayMerge(base, ours, theirs);

      expect(settle(merge, (hunk) => hunk.oursText)).toBe(ours);
      expect(settle(merge, (hunk) => hunk.theirsText)).toBe(theirs);
      expect(settle(merge, (hunk) => hunk.baseText)).toBe(base);
      for (const hunk of merge.hunks) {
        expect(ours.slice(hunk.ours.from, hunk.ours.to)).toBe(hunk.oursText);
        expect(theirs.slice(hunk.theirs.from, hunk.theirs.to)).toBe(hunk.theirsText);
        expect(merge.result.slice(hunk.result.from, hunk.result.to)).toBe(initialResultText(hunk));
      }
    }
  });

  it('reproduces either side exactly with no merge base', () => {
    for (let seed = 1; seed <= 100; seed++) {
      const next = random(seed);
      const lines = Array.from({ length: 1 + Math.floor(next() * 20) }, (_, index) => `line ${index % 5}`);
      const ours = file(...mutate(lines, next, 'o'));
      const theirs = file(...mutate(lines, next, 't'));
      const merge = computeThreeWayMerge(null, ours, theirs);

      expect(settle(merge, (hunk) => hunk.oursText)).toBe(ours);
      expect(settle(merge, (hunk) => hunk.theirsText)).toBe(theirs);
    }
  });
});

describe('resultHunkStatus', () => {
  it('flags an undecided conflict as unresolved', () => {
    expect(resultHunkStatus({ kind: 'conflict', resolved: false })).toBe('unresolved');
  });

  it('distinguishes a decided conflict from a change that merged on its own', () => {
    expect(resultHunkStatus({ kind: 'conflict', resolved: true })).toBe('resolved');
    expect(resultHunkStatus({ kind: 'ours', resolved: true })).toBe('merged');
    expect(resultHunkStatus({ kind: 'both', resolved: true })).toBe('merged');
  });
});

describe('sideHunkStatus', () => {
  it('marks a side of an undecided conflict as conflicting whatever the result holds', () => {
    expect(sideHunkStatus({ kind: 'conflict', resolved: false }, 'same\n', 'same\n')).toBe('conflict');
  });

  it('compares a side with the current result once nothing is undecided', () => {
    expect(sideHunkStatus({ kind: 'conflict', resolved: true }, 'ours\n', 'ours\n')).toBe('same');
    expect(sideHunkStatus({ kind: 'conflict', resolved: true }, 'ours\n', 'theirs\n')).toBe('differs');
    expect(sideHunkStatus({ kind: 'theirs', resolved: true }, 'base\n', 'theirs\n')).toBe('differs');
  });
});
