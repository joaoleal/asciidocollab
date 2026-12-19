'use client';

import { useCallback, useState } from 'react';
import { flushSync } from 'react-dom';

/** The slice of a fixed-row-height list that is on (or just beyond) screen. */
export interface RowWindow {
  /** Index of the first row to render. */
  start: number;
  /** One past the index of the last row to render. */
  end: number;
  /** Height, in px, of the space above the first rendered row. */
  offsetTop: number;
  /** Height, in px, of the whole list, rendered or not — what the scrollbar measures. */
  totalHeight: number;
}

/**
 * Works out which rows of a fixed-row-height list are visible at a scroll offset, padded by
 * `overscan` rows on each side so a fast scroll does not flash empty space. Pure.
 *
 * @param scrollTop - The scroll container's current scroll offset, in px.
 * @param viewportHeight - The scroll container's visible height, in px.
 * @param rowHeight - Every row's height, in px.
 * @param count - How many rows the list has.
 * @param overscan - Extra rows to render beyond each edge of the viewport.
 * @returns The rows to render and where they sit.
 */
export function computeRowWindow(
  scrollTop: number,
  viewportHeight: number,
  rowHeight: number,
  count: number,
  overscan: number,
): RowWindow {
  const totalHeight = count * rowHeight;
  const maxScrollTop = Math.max(0, totalHeight - viewportHeight);
  const top = Math.min(Math.max(0, scrollTop), maxScrollTop);
  const first = Math.floor(top / rowHeight);
  const visibleCount = Math.ceil(viewportHeight / rowHeight) + 1;
  const start = Math.max(0, first - overscan);
  const end = Math.min(count, first + visibleCount + overscan);
  return { start, end, offsetTop: start * rowHeight, totalHeight };
}

/** Options for {@link useWindowedRows}. */
export interface WindowedRowsOptions {
  /** How many rows the list has. */
  count: number;
  /** Every row's height, in px. */
  rowHeight: number;
  /** The scroll container's visible height, in px — fixed, so no layout measurement is needed. */
  viewportHeight: number;
  /** Extra rows rendered beyond each edge of the viewport. Defaults to 8. */
  overscan?: number;
}

/** The window to render plus the scroll handler that keeps it current. */
export interface WindowedRows extends RowWindow {
  /**
   * Attach to the scroll container's `onScroll`.
   *
   * @param event - The scroll event, read for the container's new offset.
   */
  onScroll: (event: React.UIEvent<HTMLElement>) => void;
  /** The container's scroll offset the window was computed from, in px. */
  scrollTop: number;
  /**
   * Records an offset the caller moved the container to itself (keyboard navigation revealing a
   * row), so the window follows without waiting for the scroll event.
   *
   * @param top - The new offset, in px.
   */
  setScrollTop: (top: number) => void;
}

/** A scroll container's offset, kept current by a handler that renders in the scroll's own frame. */
export interface ScrollOffset {
  /** The container's scroll offset, in px, as of its latest scroll event. */
  scrollTop: number;
  /**
   * Records an offset the caller moved the container to itself (a reset, keyboard navigation).
   *
   * @param top - The new offset, in px.
   */
  setScrollTop: (top: number) => void;
  /**
   * Attach to the scroll container's `onScroll`.
   *
   * @param event - The scroll event, read for the container's new offset.
   */
  onScroll: (event: React.UIEvent<HTMLElement>) => void;
}

/**
 * Tracks a windowed list's scroll offset so the rows for a new offset are in the DOM by the time the
 * scroll event returns. The browser paints right after dispatching scroll events; React would
 * otherwise render a scroll's state update as a continuous-priority task, after that paint, so a
 * jump of more than the overscan showed the list empty for a frame. Rendering synchronously inside
 * the handler (`flushSync`) puts the new rows into the very frame that shows the new offset.
 *
 * @returns The current offset, its setter, and the scroll handler to attach.
 */
export function useScrollOffset(): ScrollOffset {
  const [scrollTop, setScrollTop] = useState(0);
  const onScroll = useCallback((event: React.UIEvent<HTMLElement>) => {
    const top = event.currentTarget.scrollTop;
    flushSync(() => setScrollTop(top));
  }, []);
  return { scrollTop, setScrollTop, onScroll };
}

/**
 * Windows a long fixed-row-height list so only the rows near the viewport are mounted: thousands of
 * rows cost the same to render as a screenful. The container's height is a fixed number rather than
 * a measured one, which keeps the window right in environments with no layout (and on first paint).
 * A scroll renders its new window in the same frame (see {@link useScrollOffset}).
 *
 * @param options - Row count, row height, viewport height and overscan.
 * @returns The window to render and the scroll handler to attach.
 */
export function useWindowedRows({ count, rowHeight, viewportHeight, overscan = 8 }: WindowedRowsOptions): WindowedRows {
  const { scrollTop, setScrollTop, onScroll } = useScrollOffset();
  return { ...computeRowWindow(scrollTop, viewportHeight, rowHeight, count, overscan), onScroll, scrollTop, setScrollTop };
}
