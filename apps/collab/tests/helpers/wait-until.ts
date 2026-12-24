/** How long to sleep between two checks of the condition. */
const POLL_INTERVAL_MS = 5;

/** Taken before a test can put fake timers in its place: the wait is on real I/O. */
const realSetTimeout = setTimeout;

/** How many checks to make before giving up: at least five seconds' worth. */
const MAX_POLLS = 1000;

/**
 * Polls until `condition` holds, for a test that waits on real I/O or timers.
 *
 * The limit counts polls rather than elapsed time, so a stall on a loaded machine uses up one poll
 * instead of the whole wait.
 *
 * @param condition - Checked before every sleep; the wait ends once it is true.
 * @returns Once the condition holds.
 * @throws {Error} If the condition still does not hold after the last poll.
 */
export async function waitUntil(condition: () => boolean | Promise<boolean>): Promise<void> {
  for (let poll = 0; poll < MAX_POLLS; poll += 1) {
    if (await condition()) return;
    await new Promise<void>((resolve) => { realSetTimeout(resolve, POLL_INTERVAL_MS); });
  }
  throw new Error('waitUntil: the condition was never met');
}
