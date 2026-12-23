import { configure } from '@testing-library/react';

/** How often the event loop is sampled while a wait polls. */
const SAMPLE_INTERVAL_MS = 25;

/** A gap between two samples from which on the wait did not get the time it was promised. */
const STALL_MS = 250;

/** How often one wait may start over, so a condition that never holds still fails with its own error. */
const MAX_RESTARTS = 3;

/** Whether Jest's fake timers are installed, on which `waitFor` keeps virtual time that cannot stall. */
function fakeTimersInstalled(): boolean {
  return Object.hasOwn(globalThis.setTimeout, 'clock');
}

/** Samples the event loop from now on; `stop` ends it and says whether the loop was blocked meanwhile. */
function watchForStall(): { stop: () => boolean } {
  let longestGap = 0;
  let lastSample = performance.now();
  const sample = () => {
    const now = performance.now();
    longestGap = Math.max(longestGap, now - lastSample);
    lastSample = now;
  };
  const sampler = setInterval(sample, SAMPLE_INTERVAL_MS);
  return {
    stop: () => {
      clearInterval(sampler);
      sample();
      return longestGap >= STALL_MS;
    },
  };
}

/**
 * Runs one `waitFor`, and runs it again if it timed out while the event loop was blocked.
 *
 * `waitFor` allows one second of wall-clock time. When a loaded machine blocks the process for longer
 * than that, the deadline is overdue before React has had a turn to render, and the wait fails on
 * state that was about to arrive. A wait that had its full second on a responsive loop fails as usual.
 *
 * @param wait - Starts the wait; it only polls, so starting it over is the same as polling longer.
 * @returns What the wait resolved with.
 * @throws {unknown} The wait's own error, when it timed out without a stall or ran out of restarts.
 */
async function restartAfterStall<T>(wait: () => Promise<T>): Promise<T> {
  for (let restarts = 0; ; restarts += 1) {
    const watch = watchForStall();
    try {
      const result = await wait();
      watch.stop();
      return result;
    } catch (error) {
      if (!watch.stop() || restarts === MAX_RESTARTS) throw error;
    }
  }
}

/** Makes every `waitFor`, `findBy*` and `waitForElementToBeRemoved` of a suite survive a blocked event loop. */
export function installStallTolerantWait(): void {
  // `asyncWrapper` is Testing Library's own option: the function it runs every wait through.
  configure(({ asyncWrapper }) => ({
    // Under fake timers the wait goes through untouched: even one more microtask would shift their order.
    asyncWrapper: (wait) => asyncWrapper(fakeTimersInstalled() ? wait : () => restartAfterStall(wait)),
  }));
}
