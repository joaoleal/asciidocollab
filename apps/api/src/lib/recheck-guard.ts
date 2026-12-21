/** Re-checks of one stream that may fail in a row before the stream is closed. */
export const RECHECK_FAILURES_MAX = 3;

/** What a guarded re-check does. */
export interface GuardedRecheck {
  /** Asks whether the listener may go on, and closes its stream when not; rejects when it could not ask. */
  readonly check: () => Promise<unknown>;
  /**
   * Hears of a check that failed.
   *
   * @param error - What the check rejected with.
   * @param givingUp - True for the last failure allowed in a row: the stream must be closed.
   */
  readonly failed: (error: unknown, givingUp: boolean) => void;
}

/**
 * Keeps a long-lived stream's periodic access check honest when the check itself fails: a passing storage
 * error leaves the stream open for the next check, but a stream whose access could not be confirmed
 * {@link RECHECK_FAILURES_MAX} times in a row is given up, since nobody knows whether it may still listen.
 *
 * @param recheck - The check and who hears of its failures.
 * @returns Runs one check; it never rejects.
 */
export function recheckGuard(recheck: GuardedRecheck): () => Promise<void> {
  let failures = 0;
  return async () => {
    try {
      await recheck.check();
      failures = 0;
    } catch (error) {
      failures += 1;
      recheck.failed(error, failures >= RECHECK_FAILURES_MAX);
    }
  };
}
