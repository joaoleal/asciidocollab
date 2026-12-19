/**
 * Runs `tick` every `intervalMs` while the page is visible, and not at all while it is hidden: a
 * background tab polls nothing. When the page becomes visible again `tick` runs at once (whatever it
 * reads may have changed meanwhile) and the interval restarts from there.
 *
 * Does not run `tick` on start — callers load once themselves, so they control that first read.
 *
 * @param tick - The poll to run.
 * @param intervalMs - Spacing between polls while visible.
 * @returns Stops the polling and removes the visibility listener.
 */
export function startVisibleInterval(tick: () => void, intervalMs: number): () => void {
  let timer: ReturnType<typeof setInterval> | null = null;

  const startTimer = () => {
    if (timer === null) timer = setInterval(tick, intervalMs);
  };
  const stopTimer = () => {
    if (timer !== null) clearInterval(timer);
    timer = null;
  };

  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      stopTimer();
      return;
    }
    if (timer !== null) return;
    tick();
    startTimer();
  };

  if (document.visibilityState !== 'hidden') startTimer();
  document.addEventListener('visibilitychange', onVisibilityChange);

  return () => {
    stopTimer();
    document.removeEventListener('visibilitychange', onVisibilityChange);
  };
}
