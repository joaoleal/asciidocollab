/**
 * @file Line endings. The editor, and with it every shared document, counts a line break as one
 * character whatever the file has there, so a text with Windows line endings must never get that far:
 * offsets would point further past the place they mean with every line. Texts are therefore edited
 * with `\n` alone ({@link withUnixLineEndings}), and a file gets its own endings back when it is
 * written ({@link restoreLineEndings}).
 */

/** What ends a line: Unix, Windows or classic Mac OS. */
export type LineEnding = '\n' | '\r\n' | '\r';

/** Every line break CodeMirror recognises. */
const LINE_BREAK = /\r\n?|\n/g;

function toLineEnding(lineBreak: string): LineEnding {
  return lineBreak === '\r\n' || lineBreak === '\r' ? lineBreak : '\n';
}

function lineEndingsOf(text: string): LineEnding[] {
  return (text.match(LINE_BREAK) ?? []).map((lineBreak) => toLineEnding(lineBreak));
}

function mostFrequent(endings: readonly LineEnding[]): LineEnding | null {
  const counts = new Map<LineEnding, number>();
  for (const ending of endings) counts.set(ending, (counts.get(ending) ?? 0) + 1);
  let usual: LineEnding | null = null;
  for (const [ending, count] of counts) {
    if (usual === null || count > (counts.get(usual) ?? 0)) usual = ending;
  }
  return usual;
}

/**
 * Rewrites every line break as `\n`, which is how the editor counts them.
 *
 * @param text - A text with any mix of line breaks.
 * @returns The same lines, separated by `\n`.
 */
export function withUnixLineEndings(text: string): string {
  return text.includes('\r') ? text.replaceAll(LINE_BREAK, '\n') : text;
}

/**
 * Tells which line ending most lines of a text have; the first one found wins a draw.
 *
 * @param text - A text with any mix of line breaks.
 * @returns The usual ending, or null for a text without a line break.
 */
export function usualLineEnding(text: string): LineEnding | null {
  return mostFrequent(lineEndingsOf(text));
}

/** Where each line is, or -1 for one that is there more than once. */
function onlyPlaces(lines: readonly string[]): Map<string, number> {
  const places = new Map<string, number>();
  for (const [index, line] of lines.entries()) places.set(line, places.has(line) ? -1 : index);
  return places;
}

/**
 * Finds lines that both texts have exactly once and in the same order, as pairs of line numbers. The
 * longest such run is kept, so that a moved paragraph does not throw off the lines around it.
 */
function commonUniqueLines(before: readonly string[], after: readonly string[]): Array<[number, number]> {
  const places = onlyPlaces(before);
  const pairs: Array<[number, number]> = [];
  for (const [line, newIndex] of onlyPlaces(after)) {
    const oldIndex = places.get(line);
    if (newIndex !== -1 && oldIndex !== undefined && oldIndex !== -1) pairs.push([oldIndex, newIndex]);
  }
  pairs.sort((a, b) => a[1] - b[1]);

  // `ends[n]` is the pair on which the best run of n + 1 pairs ends; `previous` leads back through it.
  const ends: number[] = [];
  const previous: number[] = [];
  for (const [index, [oldIndex]] of pairs.entries()) {
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (pairs[ends[middle]][0] < oldIndex) low = middle + 1;
      else high = middle;
    }
    previous.push(low > 0 ? ends[low - 1] : -1);
    ends[low] = index;
  }
  const run: Array<[number, number]> = [];
  for (let index = ends.at(-1) ?? -1; index !== -1; index = previous[index]) run.push(pairs[index]);
  return run.toReversed();
}

/** For every line of `after`, the line of `before` it is or was made from; undefined for a new line. */
function originalLines(before: readonly string[], after: readonly string[]): Array<number | undefined> {
  const origin = Array.from<number | undefined>({ length: after.length });
  let oldStart = 0;
  let newStart = 0;

  /** Pairs up the lines before the given ones: equal ones from both sides, then whatever is between. */
  const settleUpTo = (oldLimit: number, newLimit: number): void => {
    let oldEnd = oldLimit;
    let newEnd = newLimit;
    while (oldStart < oldEnd && newStart < newEnd && before[oldStart] === after[newStart]) {
      origin[newStart++] = oldStart++;
    }
    while (oldStart < oldEnd && newStart < newEnd && before[oldEnd - 1] === after[newEnd - 1]) {
      origin[--newEnd] = --oldEnd;
    }
    // Lines that were rewritten in place stay what they were; more lines than before are new ones.
    while (oldStart < oldEnd && newStart < newEnd) origin[newStart++] = oldStart++;
    oldStart = oldLimit;
    newStart = newLimit;
  };

  for (const [oldIndex, newIndex] of commonUniqueLines(before, after)) settleUpTo(oldIndex, newIndex);
  settleUpTo(before.length, after.length);
  return origin;
}

/**
 * Gives an edited text the line endings of the file it goes to. In a file that mixes them, each line
 * keeps the ending it has there, so that only edited lines ever differ; a line that is new gets the
 * ending most lines of the file have.
 *
 * @param text - The edited text.
 * @param original - The file's text as it is now, with its own endings.
 * @param fallback - The ending for a file that has no line break to go by.
 * @returns The lines of `text` with the file's endings.
 */
export function restoreLineEndings(text: string, original: string, fallback: LineEnding = '\n'): string {
  const unix = withUnixLineEndings(text);
  const endings = lineEndingsOf(original);
  const usual = mostFrequent(endings) ?? fallback;
  if (endings.every((ending) => ending === usual)) {
    return usual === '\n' ? unix : unix.replaceAll('\n', usual);
  }

  const lines = unix.split('\n');
  const origin = originalLines(withUnixLineEndings(original).split('\n'), lines);
  return joinLines(
    lines,
    lines.map((_line, index) => {
      if (index === lines.length - 1) return '';
      const from = origin[index];
      return (from === undefined ? undefined : endings[from]) ?? usual;
    }),
  );
}

/**
 * Puts lines back together with the ending chosen for each, keeping every ending one line break. A
 * lone `\r` directly followed by an empty line ended by `\n` would read as a single `\r\n`, and the
 * file would lose a line the document still has; that empty line takes the `\r` as well. No file can
 * hold that pair as two breaks, so it only ever arises where an edited line meets a kept one.
 *
 * @param lines - The lines, without their endings.
 * @param endings - The ending of each line; `''` for a last line without one.
 * @returns The text with one line break between every two lines.
 */
export function joinLines(lines: readonly string[], endings: readonly string[]): string {
  let text = '';
  let previous = '';
  for (const [index, line] of lines.entries()) {
    const chosen = endings[index] ?? '';
    const ending = previous === '\r' && line === '' && chosen === '\n' ? '\r' : chosen;
    text += line + ending;
    previous = line === '' && ending === '' ? previous : ending;
  }
  return text;
}
