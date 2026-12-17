/**
 * Points a read-only diff editor at one line: the line a blame entry was opened from. Diff views
 * collapse long unchanged stretches, and the line someone clicked in blame is very often inside one
 * (it was written by that commit, but the lines around it were not changed by the commit being
 * shown), so "scroll to it" alone would land on a "N unchanged lines" bar. Revealing a line
 * ({@link revealDiffLine}) first expands the collapsed region holding the line — on both sides of a side-by-side view, so
 * they stay aligned — then marks it and scrolls it to the middle of the view.
 */
import { StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state';
import { Decoration, EditorView } from '@codemirror/view';
import { getChunks, mergeViewSiblings, uncollapseUnchanged, type Chunk } from '@codemirror/merge';

/**
 * How diff views collapse unchanged text: three lines of context around each change, and only
 * stretches of at least four lines collapsed. The values are `@codemirror/merge`'s own defaults,
 * spelled out because {@link revealDiffLine} must compute the same regions the view collapsed.
 */
export const DIFF_COLLAPSE = { margin: 3, minSize: 4 };

/** Replaces the focused line (1-based), or clears it with `null`. */
const setFocusedLine = StateEffect.define<number | null>();

/** The focused line, 1-based, or `null` when none is. */
const focusedLineField = StateField.define<number | null>({
  create: () => null,
  update(value, tr) {
    let next = value;
    for (const effect of tr.effects) {
      if (effect.is(setFocusedLine)) next = effect.value;
    }
    return next;
  },
});

/** Highlights the focused line's whole row. */
const focusedLineDecorations = EditorView.decorations.compute([focusedLineField], (state) => {
  const lineNumber = state.field(focusedLineField);
  if (lineNumber === null) return Decoration.none;
  return Decoration.set([Decoration.line({ class: 'cm-diff-focus-line' }).range(state.doc.line(lineNumber).from)]);
});

/** The focused line's look: a tinted row with an accent bar, from the theme's own tokens. */
const focusedLineTheme = EditorView.baseTheme({
  '.cm-diff-focus-line': {
    backgroundColor: 'hsl(var(--primary) / 0.14)',
    boxShadow: 'inset 3px 0 0 hsl(var(--primary))',
  },
});

/** The field, its decoration and its look, installed on first use by {@link revealDiffLine}. */
const focusExtension: Extension = [focusedLineField, focusedLineDecorations, focusedLineTheme];

/**
 * The line a {@link revealDiffLine} call marked in `state`, or `null` when none was.
 *
 * @param state - The editor state to read.
 * @returns The focused 1-based line number, or null.
 */
export function focusedLineNumber(state: EditorState): number | null {
  return state.field(focusedLineField, false) ?? null;
}

/**
 * Finds the line in `text` that reads exactly `lineText`, choosing the one nearest `hintLine` when it
 * repeats. Blame reports a line by its number in the CURRENT file, while a commit's version of that
 * file may have it elsewhere (lines were added above it since), so the text is the reliable key and
 * the number only breaks ties. Line endings are not part of a line here: they may have changed since,
 * and git reports a Windows line with its `\r`. With no match — or no text to match — the hint is used, kept inside
 * the document.
 *
 * @param text - The document to search.
 * @param lineText - The exact text of the wanted line, when known.
 * @param hintLine - The 1-based line number the caller believes it is at.
 * @returns A 1-based line number inside `text`.
 */
export function locateLine(text: string, lineText: string | undefined, hintLine: number): number {
  const allLines = text.split(/\r\n?|\n/);
  const clamped = Math.min(Math.max(1, hintLine), allLines.length);
  if (lineText === undefined) return clamped;
  const wanted = lineText.endsWith('\r') ? lineText.slice(0, -1) : lineText;
  let best: number | null = null;
  for (const [index, line] of allLines.entries()) {
    if (line !== wanted) continue;
    const candidate = index + 1;
    if (best === null || Math.abs(candidate - clamped) < Math.abs(best - clamped)) best = candidate;
  }
  return best ?? clamped;
}

/** The side-specific start/end of a chunk. */
function chunkBounds(chunk: Chunk, isA: boolean): { from: number; to: number } {
  return isA ? { from: chunk.fromA, to: chunk.toA } : { from: chunk.fromB, to: chunk.toB };
}

/**
 * The document position where the collapsed unchanged region containing `lineNumber` starts, or
 * `null` when the line is not collapsed. Mirrors how `@codemirror/merge` lays the regions out (the
 * stretch between two changes, less {@link DIFF_COLLAPSE}'s margin on each side, when it is at least
 * its minimum size), because expanding one takes its exact start position.
 */
function collapsedRegionStart(state: EditorState, lineNumber: number): number | null {
  const found = getChunks(state);
  if (!found) return null;
  const isA = found.side === 'a';
  const { doc } = state;
  let previousLine = 1;
  for (let index = 0; ; index += 1) {
    const chunk = index < found.chunks.length ? found.chunks[index] : null;
    const collapseFrom = index === 0 ? 1 : previousLine + DIFF_COLLAPSE.margin;
    const collapseTo = chunk
      ? doc.lineAt(chunkBounds(chunk, isA).from).number - 1 - DIFF_COLLAPSE.margin
      : doc.lines;
    const size = collapseTo - collapseFrom + 1;
    if (size >= DIFF_COLLAPSE.minSize && lineNumber >= collapseFrom && lineNumber <= collapseTo) {
      return doc.line(collapseFrom).from;
    }
    if (!chunk) return null;
    previousLine = doc.lineAt(Math.min(doc.length, chunkBounds(chunk, isA).to)).number;
  }
}

/**
 * Maps a position in one side of a side-by-side view to the corresponding position in the other,
 * across the changes between them — how `@codemirror/merge` itself pairs the two sides' collapsed
 * regions.
 */
function mapAcrossChunks(position: number, chunks: readonly Chunk[], fromA: boolean): number {
  let startOurs = 0;
  let startOther = 0;
  for (const chunk of chunks) {
    const ours = chunkBounds(chunk, fromA);
    if (ours.from >= position) break;
    const other = chunkBounds(chunk, !fromA);
    startOurs = ours.to;
    startOther = other.to;
  }
  return startOther + (position - startOurs);
}

/**
 * Expands whatever hides `lineNumber`, marks it as the focused line, and scrolls it to the middle of
 * the view. In a side-by-side view the matching region of the other side is expanded too, so both
 * sides stay aligned. A line past the end of the document is clamped to the last line.
 *
 * @param view - The diff editor holding the line (a side of a `MergeView`, or a unified diff view).
 * @param lineNumber - The 1-based line to reveal.
 */
export function revealDiffLine(view: EditorView, lineNumber: number): void {
  const line = view.state.doc.line(Math.min(Math.max(1, lineNumber), view.state.doc.lines));
  if (view.state.field(focusedLineField, false) === undefined) {
    view.dispatch({ effects: StateEffect.appendConfig.of(focusExtension) });
  }

  const regionStart = collapsedRegionStart(view.state, line.number);
  if (regionStart !== null) {
    const siblings = mergeViewSiblings(view);
    const found = getChunks(view.state);
    if (siblings && found) {
      const other = siblings.a === view ? siblings.b : siblings.a;
      other.dispatch({
        effects: uncollapseUnchanged.of(mapAcrossChunks(regionStart, found.chunks, found.side === 'a')),
      });
    }
    view.dispatch({ effects: uncollapseUnchanged.of(regionStart) });
  }

  view.dispatch({
    effects: [setFocusedLine.of(line.number), EditorView.scrollIntoView(line.from, { y: 'center' })],
  });
}
