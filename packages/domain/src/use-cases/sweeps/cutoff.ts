/** Milliseconds in a day. */
const DAY_MS = 86_400_000;

/**
 * Finds the moment before which records kept for some days are old.
 *
 * @param now - The time of the sweep.
 * @param days - For how many days they are kept; any whole number, so that a huge one keeps them for good.
 * @returns The moment that many days ago, never before 1970: a database refuses dates much earlier.
 */
export function daysBefore(now: Date, days: number): Date {
  return new Date(Math.max(0, now.getTime() - days * DAY_MS));
}
