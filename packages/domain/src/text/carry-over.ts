import type { TextRange } from '@asciidocollab/asciidoc-core';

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

const HIGH_HALF = /[\uD800-\uDBFF]/;
const LOW_HALF = /[\uDC00-\uDFFF]/;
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
 * Finds which whole lines differ between two texts.
 *
 * @param before - The text to start from.
 * @param after - The text to arrive at.
 * @returns The edits in order, each made of whole lines; none overlap.
 */
export function findLineEdits(before: string, after: string): TextEdit[] {
  return toEdits(before.match(LINES) ?? [], after.match(LINES) ?? [], 0);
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
  return findLineEdits(before, after).flatMap((edit) => {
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

/**
 * Whether an edit changes anything in a range. Typing right at either edge of a non-empty range is
 * outside it; for an empty range, a place to insert at, any edit there counts, typing included.
 *
 * @param edit - One edit, in the coordinates the range is in.
 * @param range - The anchored range.
 * @returns True when the edit touches the range.
 */
function touches(edit: TextEdit, range: TextRange): boolean {
  if (edit.from === edit.to && edit.insert === '') return false;
  if (range.from === range.to) return edit.from <= range.from && edit.to >= range.from;
  if (edit.from === edit.to) return edit.from > range.from && edit.from < range.to;
  return edit.from < range.to && edit.to > range.from;
}

/**
 * Carries an anchored range over the revisions made to a text since the anchor was resolved.
 *
 * @param range - The range in the text the anchor was resolved in.
 * @param revisions - Each later revision's edits in order, each list in the coordinates of the text
 *   before that revision, ordered by position and not overlapping.
 * @returns The range in the latest text, or null when a revision touched it: the anchored text is no
 *   longer the text the agent read, which is a conflict.
 */
export function carryRange(range: TextRange, revisions: readonly (readonly TextEdit[])[]): TextRange | null {
  let current = range;
  for (const edits of revisions) {
    let shift = 0;
    for (const edit of edits) {
      if (touches(edit, current)) return null;
      if (edit.to <= current.from) shift += edit.insert.length - (edit.to - edit.from);
    }
    current = { from: current.from + shift, to: current.to + shift };
  }
  return current;
}

/** The place of the first item a test holds for, when it holds for every item after it too; the length when for none. */
function firstIndex<T>(items: readonly T[], holds: (item: T) => boolean): number {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (holds(items[middle])) high = middle;
    else low = middle + 1;
  }
  return low;
}

/**
 * Moves edits of a text along with what was typed in it since. One is left out when somebody typed in its
 * place or right beside it, as what stands there may have become something else.
 *
 * @param edits - The edits, in the coordinates of `before`.
 * @param before - The text they were worked out on.
 * @param after - What it has become.
 * @returns The other edits, in the coordinates of `after`.
 */
export function moveEdits(edits: readonly TextEdit[], before: string, after: string): TextEdit[] {
  const typed = findEdits(before, after, 'character');
  return edits.flatMap(({ from, to, insert }) => {
    const around = carryRange({ from: from - 1, to: to + 1 }, [typed]);
    return around === null ? [] : [{ from: around.from + 1, to: around.to - 1, insert }];
  });
}

/**
 * Finds what is where a range was, after edits that may have touched it: the range grows over every edit
 * that reached into it, so that whoever wrote there finds their text in it.
 *
 * @param range - The range in the text before the edits.
 * @param edits - The edits, ordered and not overlapping.
 * @returns The range in the text after them.
 */
export function rangeAfter(range: TextRange, edits: readonly TextEdit[]): TextRange {
  return moverOver(edits)(range);
}

/**
 * Prepares to carry many ranges over the same edits, so that each takes a search among them instead of a
 * walk over all.
 *
 * @param edits - The edits, ordered and not overlapping.
 * @returns What {@link rangeAfter} answers for a range and these edits.
 */
export function moverOver(edits: readonly TextEdit[]): (range: TextRange) => TextRange {
  // How much longer the text is after the edits before each index.
  const growth = [0];
  for (const { from, to, insert } of edits) growth.push((growth.at(-1) ?? 0) + insert.length - (to - from));
  return (range) => {
    let first = firstIndex(edits, ({ to }) => to >= range.from);
    let end = firstIndex(edits, ({ from }) => from > range.to);
    while (first < end && !touches(edits[first], range)) first += 1;
    while (first < end && !touches(edits[end - 1], range)) end -= 1;
    if (first >= end) {
      const shift = growth[firstIndex(edits, ({ to }) => to > range.from)];
      return { from: range.from + shift, to: range.to + shift };
    }
    return { from: Math.min(range.from, edits[first].from) + growth[first], to: Math.max(range.to, edits[end - 1].to) + growth[end] };
  };
}

/** Finds what is where a range was, after revisions that may have touched it. */
function rangeNow(range: TextRange, revisions: readonly (readonly TextEdit[])[]): TextRange {
  let current = range;
  for (const edits of revisions) current = rangeAfter(current, edits);
  return current;
}

/** How long the beginning two texts share is, whole characters only. */
function sharedStart(before: string, after: string): number {
  const limit = Math.min(before.length, after.length);
  let length = 0;
  while (length < limit && before[length] === after[length]) length += 1;
  return length > 0 && HIGH_HALF.test(before[length - 1]) ? length - 1 : length;
}

/** How long the end two texts share is, up to `limit`, whole characters only. */
function sharedEnd(before: string, after: string, limit: number): number {
  let length = 0;
  while (length < limit && before[before.length - 1 - length] === after[after.length - 1 - length]) length += 1;
  return length > 0 && LOW_HALF.test(before[before.length - length]) ? length - 1 : length;
}

/**
 * Narrows a replacement to the stretch that differs, so that applying it leaves alone what stays at
 * both ends, with the cursors and comments that are there.
 *
 * @param before - The text that is there.
 * @param after - The text that should be there.
 * @returns One edit in the coordinates of `before`; it never cuts a character of two code units in two.
 */
export function changedMiddle(before: string, after: string): TextEdit {
  const start = sharedStart(before, after);
  const end = sharedEnd(before, after, Math.min(before.length, after.length) - start);
  return { from: start, to: before.length - end, insert: after.slice(start, after.length - end) };
}

/** The lines of one text left when each line of another has taken away one like it. */
function linesLeft(lines: readonly string[], others: readonly string[]): string[] {
  const counts = new Map<string, number>();
  for (const line of others) counts.set(line, (counts.get(line) ?? 0) + 1);
  return lines.filter((line) => {
    const count = counts.get(line) ?? 0;
    if (count > 0) counts.set(line, count - 1);
    return count === 0;
  });
}

/** How long the stretch of a text is that another one replaces. */
function lost(before: string, after: string): number {
  const { from, to } = changedMiddle(before, after);
  return to - from;
}

/**
 * Counts the characters a replacement makes disappear, however much it adds. Lines that only move are
 * not lost; a line rewritten in place loses the stretch that changed; when lines come and go the lost
 * ones count whole. Takes time in proportion to the texts, whatever is in them.
 *
 * @param before - The text that is there.
 * @param after - The text that should be there.
 * @returns How many characters of `before` go.
 */
export function removedCharacters(before: string, after: string): number {
  const old = before.match(LINES) ?? [];
  const fresh = after.match(LINES) ?? [];
  const gone = linesLeft(old, fresh);
  const come = linesLeft(fresh, old);
  const byLine = gone.length === come.length
    ? gone.reduce((sum, line, index) => sum + lost(line, come[index]), 0)
    : gone.reduce((sum, line) => sum + line.length, 0);
  return Math.min(byLine, lost(before, after));
}

/**
 * The rule direct edits and accepted suggestions share: a change applies only where the text it was
 * made against is still exactly there.
 *
 * @param live - The text now.
 * @param range - Where the anchor is in `live`.
 * @param expected - The text the change expects there.
 * @returns True when `live` holds exactly `expected` over `range`.
 */
export function expectedTextHolds(live: string, range: TextRange, expected: string): boolean {
  return range.to <= live.length && live.slice(range.from, range.to) === expected;
}

/** What checking an anchored change against the live text found. */
export type AnchorCheck =
  | {
      /** The expected text is there; the change may apply over `range`. */
      readonly kind: 'holds';
      /** Where the expected text is in the live text. */
      readonly range: TextRange;
    }
  | {
      /** A later revision changed the anchored text. */
      readonly kind: 'touched';
      /** Where the anchored text was, with everything that was changed in it since. */
      readonly range: TextRange;
      /** What the live text holds there. */
      readonly actual: string;
    }
  | {
      /** Nothing touched the anchor, yet the live text there differs from the expected text. */
      readonly kind: 'mismatch';
      /** Where the anchor is in the live text. */
      readonly range: TextRange;
      /** What the live text holds there. */
      readonly actual: string;
    };

/** The inputs of {@link expectedTextAtAnchor}. */
export interface AnchoredExpectation {
  /** The anchor's range in the text it was resolved in. */
  readonly range: TextRange;
  /** The revisions made since, as {@link carryRange} takes them. */
  readonly revisions: readonly (readonly TextEdit[])[];
  /** The text now. */
  readonly live: string;
  /** The text the change expects at the anchor. */
  readonly expected: string;
}

/**
 * Carries an anchor to the live text and checks that the expected text is still there, the one place
 * this rule is decided for direct edits and accepted suggestions alike.
 *
 * @param input - The anchor, the revisions since, the live text and the expected text.
 * @returns Whether the change may apply and where, or why not.
 */
export function expectedTextAtAnchor(input: AnchoredExpectation): AnchorCheck {
  const range = carryRange(input.range, input.revisions);
  if (range === null) {
    const now = rangeNow(input.range, input.revisions);
    return { kind: 'touched', range: now, actual: input.live.slice(now.from, now.to) };
  }
  if (expectedTextHolds(input.live, range, input.expected)) return { kind: 'holds', range };
  return { kind: 'mismatch', range, actual: input.live.slice(range.from, range.to) };
}
