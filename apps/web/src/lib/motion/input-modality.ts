/** The attribute on `<html>` that names the input the user last acted with; CSS reads it. */
export const INPUT_MODALITY_ATTRIBUTE = 'data-input';

/**
 * Records on `root` whether the user last pressed a key or a pointer, so styles can skip animations for
 * someone working from the keyboard. Listens in the capture phase, so the record is current before any
 * handler opens a menu or dialog in response to the same event.
 *
 * @param root - Element that carries the attribute; the document's root element in the app.
 * @returns A function that stops listening.
 */
export function trackInputModality(root: HTMLElement): () => void {
  const view = root.ownerDocument.defaultView;
  if (view === null) return () => {};
  const onKey = () => root.setAttribute(INPUT_MODALITY_ATTRIBUTE, 'keyboard');
  const onPointer = () => root.setAttribute(INPUT_MODALITY_ATTRIBUTE, 'pointer');
  view.addEventListener('keydown', onKey, true);
  view.addEventListener('pointerdown', onPointer, true);
  return () => {
    view.removeEventListener('keydown', onKey, true);
    view.removeEventListener('pointerdown', onPointer, true);
  };
}

/**
 * Whether the user asked the system for less motion. False where the media query is unavailable.
 *
 * @returns True when `prefers-reduced-motion: reduce` matches.
 */
export function prefersReducedMotion(): boolean {
  return globalThis.window !== undefined && typeof globalThis.matchMedia === 'function'
    && globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** How long something moving from one place to another takes, in ms; `--motion-move` in CSS. */
export const MOTION_MOVE_MS = 180;
/** The easing of every entrance and move; `--motion-ease` in CSS. */
export const MOTION_EASE = 'cubic-bezier(0.2, 0, 0, 1)';
