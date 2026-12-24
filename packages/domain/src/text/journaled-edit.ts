import type { TextEdit } from './carry-over';
import { composeEdits } from './compose-edits';

/** An edit that also knows what it removed, so that it can be taken back without the text it was made in. */
export interface JournaledEdit extends TextEdit {
  /** The characters from `from` up to `to`, as they were. */
  readonly removed: string;
}

/** The edits that take a list back, in the coordinates of the text after it. */
function inverse(edits: readonly JournaledEdit[]): JournaledEdit[] {
  let shift = 0;
  return edits.map(({ from, to, insert, removed }) => {
    const start = from + shift;
    shift += insert.length - (to - from);
    return { from: start, to: start + insert.length, insert: removed, removed: insert };
  });
}

/**
 * Turns two lists of edits made one after the other into one list on the original text that knows what
 * they removed from it together. What was typed and removed again in between leaves no trace.
 *
 * @param first - Ordered, non-overlapping edits on the original text.
 * @param second - Ordered, non-overlapping edits on the text after `first`.
 * @returns Ordered, non-overlapping edits on the original text with the same result as both lists in turn.
 */
export function composeJournaledEdits(first: readonly JournaledEdit[], second: readonly JournaledEdit[]): JournaledEdit[] {
  // Composed backwards the same stretches differ, one for one, and what comes back is what was removed.
  const back = composeEdits(inverse(second), inverse(first));
  return composeEdits(first, second).map((edit, index) => ({ ...edit, removed: back[index].insert }));
}

/** Composes the lists from `start` up to `end` by halves, so that a long history is not copied once per list. */
function composeRun(lists: readonly (readonly JournaledEdit[])[], start: number, end: number): readonly JournaledEdit[] {
  if (end <= start) return [];
  if (end - start === 1) return lists[start];
  const middle = Math.floor((start + end) / 2);
  return composeJournaledEdits(composeRun(lists, start, middle), composeRun(lists, middle, end));
}

/**
 * Works out the text a document had before its latest revisions.
 *
 * @param text - The text now.
 * @param revisions - Each revision's edits in order, each list in the coordinates of the text before it.
 * @returns The text before the first of them.
 */
export function textBefore(text: string, revisions: readonly (readonly JournaledEdit[])[]): string {
  const pieces: string[] = [];
  let at = 0;
  for (const { from, to, insert } of inverse(composeRun(revisions, 0, revisions.length))) {
    pieces.push(text.slice(at, from), insert);
    at = to;
  }
  return `${pieces.join('')}${text.slice(at)}`;
}
