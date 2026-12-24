/** A request refused before it reached a session. */
export class Refusal extends Error {
  /**
   * @param status - The HTTP status.
   * @param error - The `WWW-Authenticate` error code of a 401.
   * @param retryAfter - Seconds after which asking again may succeed, when that is known.
   */
  constructor(
    readonly status: number,
    readonly error?: 'invalid_token',
    readonly retryAfter?: number,
  ) {
    super(`Refused with ${status}`);
    this.name = 'Refusal';
  }
}
