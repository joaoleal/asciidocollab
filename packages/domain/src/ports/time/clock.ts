/**
 * The current time, as every time rule sees it.
 *
 * Rules about expiry, quotas, versions and retention take this port instead of calling `new Date()`, so a
 * test can hold time still or move it, and every rule in one request reads the same source.
 */
export interface Clock {
  /**
   * Reads the current instant.
   *
   * @returns A fresh `Date` the caller may keep or change without affecting the clock.
   */
  now(): Date;
}
