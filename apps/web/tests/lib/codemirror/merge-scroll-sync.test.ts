/* @jest-environment jsdom */
import { Text } from '@codemirror/state';
import { syncMergeScroll, type ScrollPane } from '@/lib/codemirror/merge-scroll-sync';
import type { AlignedSegment } from '@/lib/git/three-way-merge';

/** jsdom has no layout, so every pane gets a fixed 10px-per-line height model. */
const LINE_HEIGHT = 10;

/** A pane with a real scroll element and `lineCount` lines of fixed height. */
function pane(lineCount: number): ScrollPane {
  const text = Text.of(Array.from({ length: lineCount }, (_, index) => `line ${index}`));
  const scrollDOM = document.createElement('div');
  const blockForLine = (lineIndex: number) => ({
    from: text.line(lineIndex + 1).from,
    top: lineIndex * LINE_HEIGHT,
    height: LINE_HEIGHT,
  });
  return {
    scrollDOM,
    state: { doc: text },
    lineBlockAtHeight: (height) => blockForLine(Math.min(lineCount - 1, Math.max(0, Math.floor(height / LINE_HEIGHT)))),
    lineBlockAt: (position) => blockForLine(text.lineAt(position).number - 1),
  };
}

/**
 * A pane whose lines have the given heights — a wrapped line is taller than its neighbours, and the
 * same line wraps differently in panes of different text.
 */
function wrappedPane(heights: readonly number[]): ScrollPane {
  const text = Text.of(heights.map((_, index) => `line ${index}`));
  const tops = heights.map((_, index) => heights.slice(0, index).reduce((sum, height) => sum + height, 0));
  const blockForLine = (lineIndex: number) => ({
    from: text.line(lineIndex + 1).from,
    top: tops[lineIndex],
    height: heights[lineIndex],
  });
  return {
    scrollDOM: document.createElement('div'),
    state: { doc: text },
    lineBlockAtHeight: (height) => {
      const index = tops.findLastIndex((top) => top <= height);
      return blockForLine(Math.max(0, index));
    },
    lineBlockAt: (position) => blockForLine(text.lineAt(position).number - 1),
  };
}

function scrollTo(view: ScrollPane, top: number): void {
  view.scrollDOM.scrollTop = top;
  view.scrollDOM.dispatchEvent(new Event('scroll'));
}

/** Result lines 10–12 are "ours" lines 10–20; a theirs-only region is result 30–31 vs theirs 30–30. */
const OURS_SEGMENTS: AlignedSegment[] = [{ a: { from: 10, to: 12 }, b: { from: 10, to: 20 } }];
const THEIRS_SEGMENTS: AlignedSegment[] = [{ a: { from: 30, to: 31 }, b: { from: 30, to: 30 } }];

function setup() {
  const ours = pane(100);
  const result = pane(100);
  const theirs = pane(100);
  const stop = syncMergeScroll(result, [
    { view: ours, segments: () => OURS_SEGMENTS },
    { view: theirs, segments: () => THEIRS_SEGMENTS },
  ]);
  return { ours, result, theirs, stop };
}

describe('syncMergeScroll', () => {
  it('scrolls both sides to the lines matching the result pane', () => {
    const { ours, result, theirs } = setup();
    scrollTo(result, 50 * LINE_HEIGHT);
    expect(ours.scrollDOM.scrollTop).toBe(58 * LINE_HEIGHT);
    expect(theirs.scrollDOM.scrollTop).toBe(49 * LINE_HEIGHT);
  });

  it('scrolls the result and the other side when a side pane scrolls', () => {
    const { ours, result, theirs } = setup();
    scrollTo(ours, 58 * LINE_HEIGHT);
    expect(result.scrollDOM.scrollTop).toBe(50 * LINE_HEIGHT);
    expect(theirs.scrollDOM.scrollTop).toBe(49 * LINE_HEIGHT);
  });

  it('interpolates inside a region of different sizes', () => {
    const { ours, result } = setup();
    scrollTo(result, 11 * LINE_HEIGHT);
    expect(ours.scrollDOM.scrollTop).toBe(15 * LINE_HEIGHT);
  });

  it('does not echo the scroll it caused back to the pane that started it', () => {
    const { ours, result } = setup();
    scrollTo(result, 50 * LINE_HEIGHT);
    // The programmatic scroll's own event arriving must not move the result pane again.
    ours.scrollDOM.dispatchEvent(new Event('scroll'));
    expect(result.scrollDOM.scrollTop).toBe(50 * LINE_HEIGHT);
  });

  it('stops syncing once stopped', () => {
    const { ours, result, stop } = setup();
    stop();
    scrollTo(result, 50 * LINE_HEIGHT);
    expect(ours.scrollDOM.scrollTop).toBe(0);
  });

  it('keeps wrapped panes on matching lines, however differently each pane wraps them', () => {
    // Line 2 wraps onto three rows in the result but stays one row in the side; line 5 the reverse.
    const result = wrappedPane([10, 10, 30, 10, 10, 10, 10, 10]);
    const side = wrappedPane([10, 10, 10, 10, 10, 40, 10, 10]);
    syncMergeScroll(result, [{ view: side, segments: () => [] }]);

    // The top of result line 4 (after the wrapped line 2) is the top of the side's line 4.
    scrollTo(result, 60);
    expect(side.scrollDOM.scrollTop).toBe(40);
    // Halfway down the side's wrapped line 5 is halfway down the result's one-row line 5.
    scrollTo(side, 70);
    expect(result.scrollDOM.scrollTop).toBe(75);
  });
});
