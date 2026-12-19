import { Text } from '@codemirror/state';
import { createFrameScheduler, rangeSpan, ribbonPath, type ConnectorPane } from '@/lib/codemirror/merge-connectors';

/** A pane whose every line is `lineHeight` tall, except the wrapped lines listed in `tall`. */
function fakePane(text: string, documentTop: number, lineHeight = 20, tall: Record<number, number> = {}): ConnectorPane {
  const lines = Text.of(text.split('\n'));
  const heights = Array.from({ length: lines.lines }, (_, index) => tall[index + 1] ?? lineHeight);
  const tops = heights.map((_, index) => heights.slice(0, index).reduce((sum, height) => sum + height, 0));
  return {
    state: { doc: lines },
    documentTop,
    lineBlockAt(position: number) {
      const number = lines.lineAt(position).number;
      return { top: tops[number - 1], bottom: tops[number - 1] + heights[number - 1] };
    },
  };
}

describe('rangeSpan', () => {
  it('spans every line a region covers, in the coordinates of the element the connectors are drawn in', () => {
    const pane = fakePane('a\nb\nc\nd\n', 100);
    // Lines 2–3 ("b\nc\n" = offsets 2..6), drawn in an overlay whose top is at 90 on screen.
    expect(rangeSpan(pane, { from: 2, to: 6 }, 90)).toEqual({ top: 30, bottom: 70 });
  });

  it('follows wrapped lines: a line that wraps onto three rows is three rows tall', () => {
    const pane = fakePane('a\nlong\nc\n', 0, 20, { 2: 60 });
    expect(rangeSpan(pane, { from: 2, to: 7 }, 0)).toEqual({ top: 20, bottom: 80 });
    expect(rangeSpan(pane, { from: 7, to: 9 }, 0)).toEqual({ top: 80, bottom: 100 });
  });

  it('draws an empty region as a zero-height mark at the top of the line it sits before', () => {
    const pane = fakePane('a\nb\n', 0);
    expect(rangeSpan(pane, { from: 2, to: 2 }, 0)).toEqual({ top: 20, bottom: 20 });
  });

  it('moves with scrolling, since the document top moves', () => {
    const pane = fakePane('a\nb\n', -40);
    expect(rangeSpan(pane, { from: 2, to: 4 }, 0)).toEqual({ top: -20, bottom: 0 });
  });
});

describe('ribbonPath', () => {
  it('joins a span on the left edge to a span on the right edge with two curves', () => {
    expect(ribbonPath({ top: 10, bottom: 30 }, { top: 50, bottom: 90 }, 24)).toBe(
      'M0 10C12 10 12 50 24 50L24 90C12 90 12 30 0 30Z',
    );
  });

  it('gives a zero-height side a sliver of height so the ribbon is still visible', () => {
    expect(ribbonPath({ top: 10, bottom: 10 }, { top: 10, bottom: 40 }, 20)).toBe(
      'M0 9C10 9 10 10 20 10L20 40C10 40 10 11 0 11Z',
    );
  });
});

describe('createFrameScheduler', () => {
  it('runs the callback once per animation frame however many times it is scheduled', () => {
    const frames: Array<() => void> = [];
    const callback = jest.fn();
    const scheduler = createFrameScheduler(callback, {
      requestAnimationFrame: (run) => frames.push(run),
      cancelAnimationFrame: jest.fn(),
    });

    scheduler.schedule();
    scheduler.schedule();
    scheduler.schedule();
    expect(frames).toHaveLength(1);
    frames[0]();
    expect(callback).toHaveBeenCalledTimes(1);

    scheduler.schedule();
    expect(frames).toHaveLength(2);
  });

  it('cancels a pending frame and never runs again once cancelled, so nothing fires after teardown', () => {
    const frames: Array<() => void> = [];
    const cancel = jest.fn();
    const callback = jest.fn();
    const scheduler = createFrameScheduler(callback, {
      requestAnimationFrame: (run) => frames.push(run),
      cancelAnimationFrame: cancel,
    });

    scheduler.schedule();
    scheduler.cancel();
    expect(cancel).toHaveBeenCalledWith(1);
    frames[0]();
    scheduler.schedule();
    expect(callback).not.toHaveBeenCalled();
    expect(frames).toHaveLength(1);
  });
});
