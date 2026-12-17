/**
 * Word-level diff, for highlighting what changed INSIDE a changed region rather than only which lines
 * it covers. Every diff on screen — a commit, the discard confirmation, the conflict resolver — marks
 * words with this one diff, so the same edit is never marked differently in two places. A text is split into word, whitespace and punctuation tokens and
 * the token lists are diffed with the same token diff the three-way merge uses for lines
 * (`diffLineUnits`, which treats each list item as one indivisible unit), so a change is always a
 * run of whole tokens. Pure: no editor, no React.
 */
import { Change } from '@codemirror/merge';
import { diffLineUnits, splitLineUnits, type TextRange } from '@/lib/git/three-way-merge';

/**
 * Longest combined length, in characters, of two texts diffed word by word. Above it a region is
 * left unmarked: the diff runs on every keystroke in the result pane, and a region that size is
 * better read line by line anyway.
 */
export const WORD_DIFF_MAX_LENGTH = 20_000;

/**
 * What a marked run means, reading from the first text to the second: `removed` text is only in the
 * first, `added` text only in the second. Replaced words are both, one in each text.
 */
export type WordChangeKind = 'removed' | 'added';

/** One marked run of tokens in one text. */
export interface WordRange extends TextRange {
  /** See {@link WordChangeKind}. */
  kind: WordChangeKind;
}

/** The marked runs in each of the two diffed texts, in order and non-overlapping. */
export interface WordDiff {
  /** Removed runs, in the first text. */
  a: WordRange[];
  /** Added runs, in the second text. */
  b: WordRange[];
}

/** A word (letters, digits, underscores in any script), a run of whitespace, or one other character. */
const WORD_TOKEN = /[\p{L}\p{N}\p{M}_]+|\s+|[^\p{L}\p{N}\p{M}_\s]/gu;

/**
 * Splits a text into the tokens a word diff compares.
 *
 * @param text - The text to split.
 * @returns The tokens, which concatenate back to exactly `text`.
 */
export function splitWordTokens(text: string): string[] {
  return text.match(WORD_TOKEN) ?? [];
}

/** Character offset at which each token starts, plus the text length at the end. */
function tokenOffsets(tokens: readonly string[]): number[] {
  const offsets = [0];
  let offset = 0;
  for (const token of tokens) {
    offset += token.length;
    offsets.push(offset);
  }
  return offsets;
}

/**
 * Diffs two texts word by word.
 *
 * @param a - The first text.
 * @param b - The second text.
 * @returns The runs that differ in each text; none for equal texts or ones over
 *   {@link WORD_DIFF_MAX_LENGTH}.
 */
export function diffWords(a: string, b: string): WordDiff {
  if (a === b || a.length + b.length > WORD_DIFF_MAX_LENGTH) return { a: [], b: [] };
  const tokensA = splitWordTokens(a);
  const tokensB = splitWordTokens(b);
  const offsetsA = tokenOffsets(tokensA);
  const offsetsB = tokenOffsets(tokensB);
  const inA: WordRange[] = [];
  const inB: WordRange[] = [];
  for (const change of diffLineUnits(tokensA, tokensB)) {
    if (change.fromA < change.toA) {
      inA.push({ from: offsetsA[change.fromA], to: offsetsA[change.toA], kind: 'removed' });
    }
    if (change.fromB < change.toB) {
      inB.push({ from: offsetsB[change.fromB], to: offsetsB[change.toB], kind: 'added' });
    }
  }
  return { a: inA, b: inB };
}

/**
 * Diffs two whole documents: line by line, then word by word inside each changed stretch. In the form
 * `@codemirror/merge` takes as its diff, so its views mark exactly the words {@link diffWords} does. A
 * stretch over {@link WORD_DIFF_MAX_LENGTH} counts as changed throughout.
 *
 * @param a - The document before.
 * @param b - The document after.
 * @returns The changed ranges, in order.
 */
export function diffDocuments(a: string, b: string): Change[] {
  const linesA = splitLineUnits(a);
  const linesB = splitLineUnits(b);
  const offsetsA = tokenOffsets(linesA);
  const offsetsB = tokenOffsets(linesB);
  return diffLineUnits(linesA, linesB).flatMap((lines) => {
    const [fromA, toA] = [offsetsA[lines.fromA], offsetsA[lines.toA]];
    const [fromB, toB] = [offsetsB[lines.fromB], offsetsB[lines.toB]];
    if (toA - fromA + (toB - fromB) > WORD_DIFF_MAX_LENGTH) return [new Change(fromA, toA, fromB, toB)];
    const wordsA = splitWordTokens(a.slice(fromA, toA));
    const wordsB = splitWordTokens(b.slice(fromB, toB));
    const wordOffsetsA = tokenOffsets(wordsA);
    const wordOffsetsB = tokenOffsets(wordsB);
    return diffLineUnits(wordsA, wordsB).map(
      (words) =>
        new Change(
          fromA + wordOffsetsA[words.fromA],
          fromA + wordOffsetsA[words.toA],
          fromB + wordOffsetsB[words.fromB],
          fromB + wordOffsetsB[words.toB],
        ),
    );
  });
}

/**
 * Merges several sets of runs of one kind over the same text into one ordered, non-overlapping set.
 *
 * @param sets - Runs over one text, each set ordered.
 * @returns The merged runs, in order; overlapping or touching ones become one.
 */
export function unionWordRanges(sets: ReadonlyArray<readonly WordRange[]>): WordRange[] {
  const all = sets.flat().toSorted((left, right) => left.from - right.from || left.to - right.to);
  const merged: WordRange[] = [];
  for (const range of all) {
    const last = merged.at(-1);
    if (last && range.from <= last.to) last.to = Math.max(last.to, range.to);
    else merged.push({ ...range });
  }
  return merged;
}

/**
 * What is left of some runs once other runs are taken out of them.
 *
 * @param ranges - The runs to cut from, ordered.
 * @param without - The runs to cut out, ordered and non-overlapping.
 * @returns The remaining pieces, in order.
 */
export function subtractWordRanges(ranges: readonly WordRange[], without: readonly WordRange[]): WordRange[] {
  return ranges.flatMap((range) => {
    const pieces: WordRange[] = [];
    let from = range.from;
    for (const cut of without) {
      if (cut.to <= from || cut.from >= range.to) continue;
      if (cut.from > from) pieces.push({ ...range, from, to: cut.from });
      from = cut.to;
    }
    if (from < range.to) pieces.push({ ...range, from });
    return pieces;
  });
}

/** Remembers each slot's last word diff, so only a region whose text changed is diffed again. */
export interface WordDiffMemo {
  /**
   * The word diff of `a` and `b`, reused when this slot last diffed the very same two texts.
   *
   * @param slot - Names what is being diffed (a region and side), so different regions never mix.
   * @param a - The first text.
   * @param b - The second text.
   * @returns The runs that differ in each text, as {@link diffWords} finds them.
   */
  diff(slot: string, a: string, b: string): WordDiff;
}

/**
 * Creates an empty {@link WordDiffMemo}. The resolver diffs every region on every keystroke in the
 * result pane, but a keystroke changes one region's text: with a memo per pane, the others cost a
 * string comparison instead of a diff (a 5,000-line file with 50 twenty-line conflicts went from
 * about 25 ms to under 2 ms a keystroke). One entry per slot, so it never outgrows the regions.
 *
 * @param compute - The diff to remember; {@link diffWords} unless a test counts the calls.
 * @returns A memo with nothing remembered yet.
 */
export function createWordDiffMemo(compute: (a: string, b: string) => WordDiff = diffWords): WordDiffMemo {
  const last = new Map<string, { a: string; b: string; result: WordDiff }>();
  return {
    diff(slot, a, b) {
      const remembered = last.get(slot);
      if (remembered && remembered.a === a && remembered.b === b) return remembered.result;
      const result = compute(a, b);
      last.set(slot, { a, b, result });
      return result;
    },
  };
}
