/** Settings of {@link RepeatedDenials}; every one has a default. */
export interface RepeatedDenialsOptions {
  /** Clock in milliseconds; injectable for tests. */
  now?: () => number;
  /** The most subjects remembered at once, so that made-up ones cannot fill the memory. */
  capacity?: number;
}

/** After this long without a denial, the next one is news again. */
const QUIET_MS = 10 * 60_000;
const DEFAULT_CAPACITY = 10_000;

/**
 * Tells the first denial of somebody's access from its repeats. A client that is turned away keeps asking,
 * and the audit log needs the fact that it was, not every attempt.
 */
export class RepeatedDenials {
  private readonly now: () => number;
  private readonly capacity: number;
  // In the order of the last denial, oldest first.
  private readonly last = new Map<string, { reason: string; at: number }>();

  /**
   * Starts with no denial known.
   *
   * @param options - The clock and the bound, for tests.
   */
  constructor(options: RepeatedDenialsOptions = {}) {
    this.now = options.now ?? Date.now;
    this.capacity = options.capacity ?? DEFAULT_CAPACITY;
  }

  /**
   * Records a denial.
   *
   * @param subject - Who was denied what. It is kept in memory, so it must not contain a secret.
   * @param reason - Why; another reason than last time is news.
   * @returns True when the same denial was recorded a short while ago.
   */
  isRepeat(subject: string, reason: string): boolean {
    const at = this.now();
    const previous = this.last.get(subject);
    this.last.delete(subject);
    this.last.set(subject, { reason, at });
    if (this.last.size > this.capacity) {
      const [oldest] = this.last.keys();
      this.last.delete(oldest);
    }
    return previous !== undefined && previous.reason === reason && at - previous.at < QUIET_MS;
  }

  /**
   * Forgets a subject's denials, because it was let in: the next one is news.
   *
   * @param subject - The same subject as given to {@link isRepeat}.
   */
  granted(subject: string): void {
    this.last.delete(subject);
  }
}
