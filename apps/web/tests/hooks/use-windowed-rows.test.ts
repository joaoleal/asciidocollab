/* @jest-environment jsdom */
import { createElement } from 'react';
import { render, screen } from '@testing-library/react';
import { computeRowWindow, useWindowedRows } from '@/hooks/use-windowed-rows';

const ROW_HEIGHT = 20;

/** A windowed list of `count` numbered rows inside a 100 px scroll viewport. */
function WindowedList({ count }: { count: number }) {
  const { start, end, offsetTop, totalHeight, onScroll } = useWindowedRows({ count, rowHeight: ROW_HEIGHT, viewportHeight: 100 });
  const rows = Array.from({ length: end - start }, (_unused, offset) =>
    createElement('div', { key: start + offset, style: { height: ROW_HEIGHT } }, `Row ${start + offset}`),
  );
  return createElement(
    'div',
    { 'data-testid': 'viewport', onScroll, style: { height: 100, overflowY: 'auto' } },
    createElement('div', { style: { height: totalHeight, paddingTop: offsetTop } }, rows),
  );
}

describe('computeRowWindow', () => {
  test('at the top, renders the first screenful plus the overscan below it', () => {
    expect(computeRowWindow(0, 100, 20, 1000, 2)).toEqual({ start: 0, end: 8, offsetTop: 0, totalHeight: 20_000 });
  });

  test('part-way down, starts the overscan above the first visible row', () => {
    expect(computeRowWindow(1000, 100, 20, 1000, 2)).toEqual({ start: 48, end: 58, offsetTop: 960, totalHeight: 20_000 });
  });

  test('a scroll offset past the end is clamped to the last screenful', () => {
    const window = computeRowWindow(1_000_000, 100, 20, 1000, 2);
    expect(window.end).toBe(1000);
    expect(window.start).toBe(993);
  });

  test('a list shorter than the viewport renders every row', () => {
    expect(computeRowWindow(0, 400, 20, 3, 8)).toEqual({ start: 0, end: 3, offsetTop: 0, totalHeight: 60 });
  });

  test('an empty list renders nothing', () => {
    expect(computeRowWindow(0, 400, 20, 0, 8)).toEqual({ start: 0, end: 0, offsetTop: 0, totalHeight: 0 });
  });
});

describe('useWindowedRows', () => {
  test('a big scroll jump mounts the rows for the new offset before the browser can paint the empty list', () => {
    render(createElement(WindowedList, { count: 5000 }));
    const viewport = screen.getByTestId('viewport');

    // Dispatched as a real browser dispatches it — outside act(), with nothing flushed afterwards —
    // because a paint can follow the scroll handler at once.
    const actEnvironment: unknown = Reflect.get(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', false);
    try {
      viewport.scrollTop = 4000 * ROW_HEIGHT;
      viewport.dispatchEvent(new Event('scroll', { bubbles: true }));

      expect(screen.getByText('Row 4000')).toBeInTheDocument();
      expect(screen.queryByText('Row 0')).not.toBeInTheDocument();
    } finally {
      Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', actEnvironment);
    }
  });
});
