/** One counting window of user-code entries for a key. */
export interface DeviceCodeAttemptWindow {
  /** When the window began; attempts are counted per key and window. */
  readonly start: Date;
  /** When the window ends; its count is forgotten after this, or after a lockout it set. */
  readonly end: Date;
  /** Until when the key is locked once the count reaches the limit. */
  readonly lockUntil: Date;
}

/** The state of a key after one attempt. */
export interface DeviceCodeAttemptCount {
  /** Attempts counted in the window, this one included. */
  readonly count: number;
  /** Until when the key is locked out, or null when it is not. */
  readonly lockedUntil: Date | null;
}

/**
 * Counts user-code entries per session and per address (`session:<id>`, `address:<sha256>`) so a
 * person, or a script guessing codes, is locked out after too many. `increment` is atomic by
 * contract: however many entries race on one key, each is counted once and the counts handed out are
 * all different.
 */
export interface DeviceCodeAttemptRepository {
  /**
   * Counts one attempt, and locks the key when the count reaches the limit.
   *
   * @param key - `session:<id>` or `address:<sha256>`.
   * @param window - The current window and the lockout end to set.
   * @param limit - Attempts allowed in a window; the attempt that reaches it sets the lockout.
   * @returns The window's count after this attempt and the lockout, if any.
   * @throws {Error} Only on a storage failure.
   */
  increment(key: string, window: DeviceCodeAttemptWindow, limit: number): Promise<DeviceCodeAttemptCount>;

  /**
   * Reads whether a key is locked out.
   *
   * @param key - `session:<id>` or `address:<sha256>`.
   * @param at - The current time.
   * @returns The latest lockout end after `at`, or null when the key is free.
   * @throws {Error} Only on a storage failure.
   */
  lockedUntil(key: string, at: Date): Promise<Date | null>;

  /**
   * Forgets windows that ended and lockouts that lapsed.
   *
   * @param at - The sweep's current time.
   * @returns How many records were forgotten.
   * @throws {Error} Only on a storage failure.
   */
  expireBefore(at: Date): Promise<number>;
}
