/**
 * The contract between the recorder (apps/web/e2e/demo/site.demo.ts) and this editor: what was recorded,
 * when each step started, where the pointer was, and what to zoom on. Times are milliseconds from the start
 * of the clip; positions are CSS pixels of a 1280×800 page.
 */

/** One browser window that was recorded. */
export interface Actor {
  /** Person on screen, e.g. "Ana Rita". */
  name: string;
  /** Footage file in the clip's folder, recorded at twice the page size. */
  video: string;
  /** Milliseconds of footage before the clip starts, cut from the front. */
  trimMs: number;
}

/** How the frame is laid out during a step. */
export type Layout = { kind: "single"; actor: string } | { kind: "split"; actors: [string, string] };

/** One storyboard step as it happened in the recording. */
export interface Step {
  id: string;
  startMs: number;
  endMs: number;
  layout: Layout;
  caption: string;
  /** Narration file in the public folder, or null for a silent step. */
  audio: string | null;
}

/** A pointer position. */
export interface PointerSample {
  t: number;
  x: number;
  y: number;
}

/** The pointer track of one actor. */
export interface PointerTrack {
  actor: string;
  samples: PointerSample[];
  clicks: PointerSample[];
}

/** A region to zoom on while something happens in it. */
export interface Focus {
  actor: string;
  from: number;
  until: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Everything the recorder wrote for one clip. */
export interface ClipTimeline {
  clip: string;
  title: string;
  durationMs: number;
  actors: Actor[];
  steps: Step[];
  pointers: PointerTrack[];
  focus: Focus[];
}

/** Page size the footage shows, in CSS pixels. */
export const PAGE = { width: 1280, height: 800 };
