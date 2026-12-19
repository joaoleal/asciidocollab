/**
 * Synchronized scrolling for the three-pane conflict resolver. The result pane is the hub: scrolling
 * it moves both sides to their matching lines, and scrolling a side moves the result (and through it
 * the other side). Matching lines come from the hunks' aligned line spans (`mapLine`), so a region
 * that is ten lines on one side and two in the result stays level across the panes instead of
 * drifting apart.
 */
import type { Text } from '@codemirror/state';
import { mapLine, type AlignedSegment } from '@/lib/git/three-way-merge';

/** The part of an `EditorView` scroll sync needs (an `EditorView` satisfies it as-is). */
export interface ScrollPane {
  /** The element that scrolls. */
  readonly scrollDOM: HTMLElement;
  /** The pane's current state; only its document is read. */
  readonly state: { readonly doc: Text };
  /**
   * Finds the line block at a height.
   *
   * @param height - A vertical offset from the top of the document.
   * @returns The line block at that height.
   */
  lineBlockAtHeight(height: number): { from: number; top: number; height: number };
  /**
   * Finds the line block containing an offset.
   *
   * @param position - A document offset.
   * @returns The line block containing it.
   */
  lineBlockAt(position: number): { top: number; height: number };
}

/** A side pane and its alignment with the result pane (`a` = result lines, `b` = this side's). */
export interface ScrollSpoke {
  /** The side pane. */
  view: ScrollPane;
  /** Read on every scroll, so the alignment follows the author's edits to the result. */
  segments: () => readonly AlignedSegment[];
}

/** The fractional 0-based line at the top of a pane's viewport. */
function topLine(pane: ScrollPane): number {
  const top = pane.scrollDOM.scrollTop;
  const block = pane.lineBlockAtHeight(top);
  const line = pane.state.doc.lineAt(block.from).number - 1;
  const within = block.height > 0 ? (top - block.top) / block.height : 0;
  return line + Math.min(1, Math.max(0, within));
}

/** The scrollTop that puts a fractional 0-based line at the top of a pane's viewport. */
function scrollTopForLine(pane: ScrollPane, line: number): number {
  const lines = pane.state.doc.lines;
  const whole = Math.min(lines - 1, Math.max(0, Math.floor(line)));
  const block = pane.lineBlockAt(pane.state.doc.line(whole + 1).from);
  return block.top + Math.max(0, line - whole) * block.height;
}

function swap(segments: readonly AlignedSegment[]): AlignedSegment[] {
  return segments.map(({ a, b }) => ({ a: b, b: a }));
}

/**
 * Keeps a result pane and its side panes scrolled to matching lines.
 *
 * @param hub - The result pane.
 * @param spokes - The side panes with their alignment to the result.
 * @returns A function that stops syncing (removes every listener).
 */
export function syncMergeScroll(hub: ScrollPane, spokes: readonly ScrollSpoke[]): () => void {
  // The scrollTop each pane was last moved to by THIS sync: its own scroll event then arrives as an
  // echo and is dropped, instead of bouncing the scroll back to the pane the user is moving.
  const expected = new Map<ScrollPane, number>();

  const moveTo = (pane: ScrollPane, top: number) => {
    if (Math.abs(pane.scrollDOM.scrollTop - top) < 1) return;
    expected.set(pane, top);
    pane.scrollDOM.scrollTop = top;
  };

  const isEcho = (pane: ScrollPane): boolean => {
    const target = expected.get(pane);
    if (target === undefined) return false;
    expected.delete(pane);
    return Math.abs(pane.scrollDOM.scrollTop - target) < 1;
  };

  const followHub = (resultLine: number, except: ScrollPane | null) => {
    for (const spoke of spokes) {
      if (spoke.view === except) continue;
      moveTo(spoke.view, scrollTopForLine(spoke.view, mapLine(spoke.segments(), resultLine)));
    }
  };

  const listeners: Array<[ScrollPane, () => void]> = [
    [
      hub,
      () => {
        if (!isEcho(hub)) followHub(topLine(hub), null);
      },
    ],
    ...spokes.map((spoke): [ScrollPane, () => void] => [
      spoke.view,
      () => {
        if (isEcho(spoke.view)) return;
        const resultLine = mapLine(swap(spoke.segments()), topLine(spoke.view));
        moveTo(hub, scrollTopForLine(hub, resultLine));
        followHub(resultLine, spoke.view);
      },
    ]),
  ];
  for (const [pane, listener] of listeners) pane.scrollDOM.addEventListener('scroll', listener, { passive: true });
  return () => {
    for (const [pane, listener] of listeners) pane.scrollDOM.removeEventListener('scroll', listener);
  };
}
