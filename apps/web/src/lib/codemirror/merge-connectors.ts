/**
 * Geometry for the conflict resolver's connectors: the ribbons drawn in the gutters between the
 * three panes, each joining a merge region in one pane to the same region in the next, the way meld
 * and IntelliJ link the two sides of a change. Positions come from CodeMirror's own line blocks
 * (`lineBlockAt`), so a wrapped line counts at its full wrapped height, and from `documentTop`, so a
 * ribbon follows its pane's scrolling. Redraws are throttled to one per animation frame.
 */
import type { Text } from '@codemirror/state';
import type { TextRange } from '@/lib/git/three-way-merge';

/** A vertical extent, in px, in the coordinate space of the element the connectors are drawn in. */
export interface VerticalSpan {
  /** Upper edge. */
  top: number;
  /** Lower edge; equal to `top` for an empty region. */
  bottom: number;
}

/** The part of an `EditorView` the connectors read (an `EditorView` satisfies it as-is). */
export interface ConnectorPane {
  /** The pane's current state; only its document is read. */
  readonly state: { readonly doc: Text };
  /** Screen position of the top of the document — moves as the pane scrolls. */
  readonly documentTop: number;
  /**
   * Finds the (possibly wrapped) line block containing an offset.
   *
   * @param position - A document offset.
   * @returns The block's extent from the top of the document.
   */
  lineBlockAt(position: number): { top: number; bottom: number };
}

/**
 * Where a region of one pane sits, relative to the connector overlay.
 *
 * @param pane - The pane the region belongs to.
 * @param range - The region: whole lines, or empty for an insertion point.
 * @param originTop - Screen position of the overlay's top edge.
 * @returns The region's extent in overlay coordinates; zero-height, at the top of the line it sits
 *   before, for an empty region.
 */
export function rangeSpan(pane: ConnectorPane, range: TextRange, originTop: number): VerticalSpan {
  const shift = pane.documentTop - originTop;
  const first = pane.lineBlockAt(Math.min(range.from, pane.state.doc.length));
  if (range.to <= range.from) return { top: first.top + shift, bottom: first.top + shift };
  const last = pane.lineBlockAt(Math.min(range.to - 1, pane.state.doc.length));
  return { top: first.top + shift, bottom: last.bottom + shift };
}

/** Height a zero-height side is drawn with, so a ribbon to an insertion point is still visible. */
const SLIVER = 1;

function visible(span: VerticalSpan): VerticalSpan {
  return span.bottom > span.top ? span : { top: span.top - SLIVER, bottom: span.top + SLIVER };
}

function px(value: number): string {
  return String(Math.round(value * 10) / 10);
}

/**
 * An SVG path joining a span on the overlay's left edge to a span on its right edge: two
 * horizontal-tangent curves (top and bottom) closed into one filled ribbon.
 *
 * @param left - The region in the left pane.
 * @param right - The region in the right pane.
 * @param width - The overlay's width.
 * @returns The path's `d` attribute.
 */
export function ribbonPath(left: VerticalSpan, right: VerticalSpan, width: number): string {
  const l = visible(left);
  const r = visible(right);
  const w = px(width);
  const mid = px(width / 2);
  return (
    `M0 ${px(l.top)}C${mid} ${px(l.top)} ${mid} ${px(r.top)} ${w} ${px(r.top)}` +
    `L${w} ${px(r.bottom)}C${mid} ${px(r.bottom)} ${mid} ${px(l.bottom)} 0 ${px(l.bottom)}Z`
  );
}

/** The animation-frame API {@link createFrameScheduler} needs (a `Window` satisfies it). */
export interface FrameClock {
  /**
   * Queues a callback for the next frame.
   *
   * @param callback - What to run.
   * @returns The request's handle.
   */
  requestAnimationFrame(callback: () => void): number;
  /**
   * Drops a queued callback.
   *
   * @param handle - The request's handle.
   */
  cancelAnimationFrame(handle: number): void;
}

/** Coalesces redraw requests into at most one per frame. */
export interface FrameScheduler {
  /** Asks for a redraw on the next frame; repeated calls before it runs share it. */
  schedule(): void;
  /** Drops any pending redraw and refuses further ones — call it on unmount. */
  cancel(): void;
}

/**
 * Wraps a redraw so any number of triggers in one frame (three panes scrolling together, a resize, an
 * edit) cost one draw, and nothing runs after teardown.
 *
 * @param callback - The redraw.
 * @param clock - Where frames come from.
 * @returns Handles to ask for a redraw and to stop for good.
 */
export function createFrameScheduler(callback: () => void, clock: FrameClock): FrameScheduler {
  let pending: number | null = null;
  let cancelled = false;
  return {
    schedule() {
      if (cancelled || pending !== null) return;
      pending = clock.requestAnimationFrame(() => {
        pending = null;
        if (!cancelled) callback();
      });
    },
    cancel() {
      cancelled = true;
      if (pending !== null) clock.cancelAnimationFrame(pending);
      pending = null;
    },
  };
}
