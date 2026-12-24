/** How recently a person must have entered their password for what needs it: five minutes. */
export const REAUTHENTICATION_WINDOW_MS = 5 * 60 * 1000;

/**
 * Tells whether a person entered their password recently enough for a step that needs it.
 *
 * @param reauthenticatedAt - When they last entered it in this session, or null.
 * @param now - The time of the step.
 * @returns True within the window; a time in the future does not count.
 */
export function isRecentlyReauthenticated(reauthenticatedAt: Date | null, now: Date): boolean {
  if (reauthenticatedAt === null) return false;
  const age = now.getTime() - reauthenticatedAt.getTime();
  return age >= 0 && age <= REAUTHENTICATION_WINDOW_MS;
}
