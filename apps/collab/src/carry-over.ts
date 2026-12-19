/** A replacement in a text: the characters from `from` up to `to` make way for `insert`. */
export interface TextEdit {
  /** Offset of the first character that goes. */
  readonly from: number;
  /** Offset just behind the last character that goes; equal to `from` for a plain insertion. */
  readonly to: number;
  /** What comes instead. */
  readonly insert: string;
}

/** A stretch of tokens that differs: these of the old sequence became those of the new one. */
interface Difference {
  readonly oldFrom: number;
  readonly oldTo: number;
  readonly newFrom: number;
  readonly newTo: number;
}

/**
 * How many single changes are looked for before a stretch is taken as replaced as a whole. Bounds time
 * and memory for two texts that have little in common; no change that is made by hand comes near.
 */
const MAX_CHANGES = 1500;

const LINES = /[^\n]*\n|[^\n]+/g;
const WORDS = /[\p{L}\p{N}_]+|\n|[^\S\n]+|[^\p{L}\p{N}_\s]/gu;
const CHARACTERS = /[\s\S]/gu;

/** Where a round starts on a diagonal: by adding a token from the diagonal above, or dropping one from below. */
function firstStop(adds: boolean, below: number, above: number): number {
  return adds ? above : below + 1;
}

/** Walks the recorded rounds of the search backwards and returns the matching token pairs, last first. */
function matchesOnPath(rounds: readonly Int32Array[], oldLength: number, newLength: number): [number, number][] {
  const matches: [number, number][] = [];
  let x = oldLength;
  let y = newLength;
  for (let round = rounds.length - 1; round >= 0; round -= 1) {
    const reached = rounds[round];
    const diagonal = x - y;
    const at = (k: number): number => reached[k + round + 1];
    const down = diagonal === -round || (diagonal !== round && at(diagonal - 1) < at(diagonal + 1));
    const startX = round === 0 ? 0 : firstStop(down, at(diagonal - 1), at(diagonal + 1));
    while (x > startX) {
      x -= 1;
      y -= 1;
      matches.push([x, y]);
    }
    if (round === 0) break;
    if (down) y -= 1;
    else x -= 1;
  }
  return matches;
}

/** Myers' greedy search for the shortest way from one sequence to the other; null when it is too long. */
function commonTokens(before: readonly string[], after: readonly string[]): [number, number][] | null {
  // `rounds[d]` holds, per diagonal -d-1 … d+1, how far d-1 changes reached; index is diagonal + d + 1.
  const rounds: Int32Array[] = [];
  const limit = Math.min(before.length + after.length, MAX_CHANGES);
  let reached = new Int32Array(3);
  for (let round = 0; round <= limit; round += 1) {
    rounds.push(reached);
    const next = new Int32Array(2 * round + 5);
    for (let diagonal = -round; diagonal <= round; diagonal += 2) {
      const left = reached[diagonal + round];
      const right = reached[diagonal + round + 2];
      const down = diagonal === -round || (diagonal !== round && left < right);
      let x = round === 0 ? 0 : firstStop(down, left, right);
      while (x < before.length && x - diagonal < after.length && before[x] === after[x - diagonal]) x += 1;
      next[diagonal + round + 2] = x;
      if (x >= before.length && x - diagonal >= after.length) {
        return matchesOnPath(rounds, before.length, after.length).toReversed();
      }
    }
    reached = next;
  }
  return null;
}

/** Every stretch in which two token sequences differ, in order. */
function differences(before: readonly string[], after: readonly string[]): Difference[] {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start += 1;
  let oldEnd = before.length;
  let newEnd = after.length;
  while (oldEnd > start && newEnd > start && before[oldEnd - 1] === after[newEnd - 1]) {
    oldEnd -= 1;
    newEnd -= 1;
  }
  if (start === oldEnd && start === newEnd) return [];
  const matches =
    start === oldEnd || start === newEnd ? [] : (commonTokens(before.slice(start, oldEnd), after.slice(start, newEnd)) ?? []);

  const found: Difference[] = [];
  let oldFrom = start;
  let newFrom = start;
  for (const [oldIndex, newIndex] of [...matches, [oldEnd - start, newEnd - start]]) {
    const oldTo = oldIndex + start;
    const newTo = newIndex + start;
    if (oldTo > oldFrom || newTo > newFrom) found.push({ oldFrom, oldTo, newFrom, newTo });
    oldFrom = oldTo + 1;
    newFrom = newTo + 1;
  }
  return found;
}

/** Turns differing tokens into edits of the text they were cut from, which starts at `offset`. */
function toEdits(before: readonly string[], after: readonly string[], offset: number): TextEdit[] {
  const edits: TextEdit[] = [];
  let token = 0;
  let position = offset;
  const advance = (to: number): number => {
    for (; token < to; token += 1) position += before[token].length;
    return position;
  };
  for (const { oldFrom, oldTo, newFrom, newTo } of differences(before, after)) {
    const from = advance(oldFrom);
    edits.push({ from, to: advance(oldTo), insert: after.slice(newFrom, newTo).join('') });
  }
  return edits;
}

/**
 * Finds what turns one text into another: whole lines first, then within the lines that differ.
 *
 * @param before - The text to start from.
 * @param after - The text to arrive at.
 * @param unit - How finely changed lines are compared: by word, so that a rewritten sentence stays
 *   readable as one change, or by character, to see exactly what somebody typed.
 * @returns The edits in order; none overlap.
 */
export function findEdits(before: string, after: string, unit: 'word' | 'character'): TextEdit[] {
  const pattern = unit === 'word' ? WORDS : CHARACTERS;
  return toEdits(before.match(LINES) ?? [], after.match(LINES) ?? [], 0).flatMap((edit) => {
    const gone = before.slice(edit.from, edit.to);
    if (gone === '' || edit.insert === '') return [edit];
    return toEdits(gone.match(pattern) ?? [], edit.insert.match(pattern) ?? [], edit.from);
  });
}

/** Where a spot of the old text is in the edited one, before or behind anything typed at that spot. */
function offsetAfter(edits: readonly TextEdit[], offset: number, behindTyped: boolean): number {
  let shift = 0;
  for (const { from, to, insert } of edits) {
    if (from > offset || (from === offset && !behindTyped)) break;
    if (to > offset) return from + shift + insert.length;
    shift += insert.length - (to - from);
  }
  return offset + shift;
}

/** The pieces of a stretch of the old text that are still there in the edited one, at their new places. */
function survivors(edits: readonly TextEdit[], from: number, to: number): TextEdit[] {
  const pieces: TextEdit[] = [];
  let start = from;
  let shift = 0;
  const keep = (end: number): void => {
    if (end > start) pieces.push({ from: start + shift, to: end + shift, insert: '' });
  };
  for (const edit of edits) {
    if (edit.from >= to) break;
    if (edit.to >= from) {
      keep(edit.from);
      start = Math.max(start, edit.to);
    }
    shift += edit.insert.length - (edit.to - edit.from);
  }
  keep(to);
  return pieces;
}

/**
 * Whether something typed remains of lines a change removes entirely. It then needs their last line
 * break, or it would run into the line below.
 */
function keepsItsLine(base: string, typed: readonly TextEdit[], { from, to, insert }: TextEdit): boolean {
  const removesLines = insert === '' && base[to - 1] === '\n' && (from === 0 || base[from - 1] === '\n');
  const left = typed.filter((edit) => edit.from >= from && edit.from < to).map((edit) => edit.insert).join('');
  return removesLines && left !== '' && !left.endsWith('\n');
}

/**
 * Applies to a text that people went on editing a change that was worked out on its earlier version.
 *
 * The result is the same as if the change had been made at the same time by another person in the
 * document: everything the change removes goes, everything it adds comes, and everything typed since
 * stays, even inside a passage that the change replaces. Nothing is ever asked or dropped; where both
 * touched the same words, both are there to be tidied up.
 *
 * @param base - The text the change was worked out on.
 * @param target - That text with the change made.
 * @param live - What the text has become in the meantime.
 * @returns The edits to make in `live`, last one first, so that each can be applied as it is.
 */
export function carryOver(base: string, target: string, live: string): TextEdit[] {
  if (live === target || base === target) return [];
  const typed = findEdits(base, live, 'character');
  return findEdits(base, target, 'word')
    .toReversed()
    .flatMap(({ from, to, insert }) => {
      // New lines go below what was typed at the end of the line above, and above what was typed on a
      // line of its own; a replacement goes where the old words were.
      const position = offsetAfter(typed, from, to > from || insert.startsWith('\n'));
      const present = live.slice(offsetAfter(typed, from, false), offsetAfter(typed, to, true));
      if (present === insert && present !== base.slice(from, to)) return []; // Both made the same change.
      const end = keepsItsLine(base, typed, { from, to, insert }) ? to - 1 : to;
      const removals = survivors(typed, from, end).toReversed();
      return insert === '' ? removals : [...removals, { from: position, to: position, insert }];
    });
}

/**
 * Tells whether a change is in a text already, judging by which version the text is nearer to.
 *
 * @param base - The text before the change.
 * @param target - The text after it.
 * @param live - The text in question, which may hold other edits as well.
 * @returns True when fewer edits lead from `target` to `live` than from `base`.
 */
export function holdsChange(base: string, target: string, live: string): boolean {
  const distance = (from: string): number =>
    findEdits(from, live, 'word').reduce((total, edit) => total + edit.insert.length + edit.to - edit.from, 0);
  return distance(target) < distance(base);
}
