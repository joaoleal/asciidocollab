/** Events a stream holds back while its listener is unconfirmed; one more ends the stream. */
export const HELD_EVENTS_MAX = 1000;

/** Checks of one stream that may fail in a row before the stream is ended. */
export const RECHECK_FAILURES_MAX = 3;

/** What a stream's gate asks, delivers and ends. */
export interface RecheckGateOptions<Item> {
  /**
   * Asks whether the listener may go on. Resolves false when it may not, after closing the stream the way
   * the stream tells its listener so; rejects when it could not ask.
   */
  readonly check: () => Promise<boolean>;
  /**
   * Sends one item on to the listener.
   *
   * @param item - What was published.
   */
  readonly deliver: (item: Item) => void;
  /** Ends the stream without a word to its listener, who connects again and is then answered afresh. */
  readonly end: () => void;
  /**
   * Hears why a check failed or the stream is being ended.
   *
   * @param problem - What went wrong: a check's rejection, or the held events overflowing.
   * @param ending - True when the gate ends the stream for it.
   */
  readonly failed: (problem: unknown, ending: boolean) => void;
}

/** One stream's gate between what is published and its listener. */
export interface RecheckGate<Item> {
  /**
   * Delivers the item at once while the listener is confirmed, else holds it until a check confirms them.
   *
   * @param item - What was published.
   */
  send(item: Item): void;
  /**
   * Asks again whether the listener may go on; everything sent from now on is held until a check that starts
   * after this call confirms it.
   *
   * @returns Settles once such a check has run, whatever it found; never rejects, and never settles while that
   *   check hangs.
   */
  recheck(): Promise<void>;
}

/**
 * Holds a long-lived stream's events while nobody knows whether its listener may still have them. Only a check
 * that confirmed the listener releases them, in order; after a failed check they stay held until a later one
 * confirms, and the stream ends after {@link RECHECK_FAILURES_MAX} failures in a row. At most one check runs and
 * one more waits, however often a check is asked for, and a stream that would hold more than
 * {@link HELD_EVENTS_MAX} events ends instead: its listener reconnects and reads afresh, which beats a silent gap.
 *
 * @param options - How the stream is checked, delivered to and ended.
 * @returns The gate; it starts with the listener confirmed.
 */
export function recheckGate<Item>(options: RecheckGateOptions<Item>): RecheckGate<Item> {
  let holding = false;
  let held: Item[] = [];
  let failures = 0;
  let over = false;
  let running: Promise<void> | null = null;
  let askedAgain = false;

  const stop = (): void => {
    over = true;
    held = [];
    options.end();
  };

  /** Runs one check; true only when it confirmed the listener. Ends the gate when the listener may not go on. */
  const attempt = async (): Promise<boolean> => {
    try {
      const allowed = await options.check();
      failures = 0;
      if (!allowed) {
        over = true;
        held = [];
      }
      return allowed;
    } catch (error) {
      failures += 1;
      const givingUp = failures >= RECHECK_FAILURES_MAX;
      options.failed(error, givingUp);
      if (givingUp) stop();
      return false;
    }
  };

  /**
   * Checks until one finishes with nothing asked meanwhile, and releases the held events if it confirmed.
   * `running` is cleared in the same turn the last check is judged, so a check asked for later starts afresh.
   */
  const settle = async (): Promise<void> => {
    try {
      for (;;) {
        askedAgain = false;
        const confirmed = await attempt();
        if (over || (!askedAgain && !confirmed)) return;
        if (askedAgain) continue;
        holding = false;
        const released = held;
        held = [];
        for (const item of released) options.deliver(item);
        return;
      }
    } finally {
      running = null;
    }
  };

  return {
    send: (item) => {
      if (over) return;
      if (!holding) {
        options.deliver(item);
        return;
      }
      if (held.length >= HELD_EVENTS_MAX) {
        options.failed(new Error(`more than ${HELD_EVENTS_MAX} events held while the listener was unconfirmed`), true);
        stop();
        return;
      }
      held.push(item);
    },
    recheck: () => {
      if (over) return Promise.resolve();
      holding = true;
      if (running !== null) {
        askedAgain = true;
        return running;
      }
      running = settle();
      return running;
    },
  };
}
