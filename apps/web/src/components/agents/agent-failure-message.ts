/**
 * Turns a failed request about an agent into a sentence for the page.
 *
 * @param error - What the request threw.
 * @param what - What was being done, after "Could not".
 * @returns A sentence naming what failed, with the reason when there is one.
 */
export function agentFailureMessage(error: unknown, what: string): string {
  return error instanceof Error && error.message !== '' ? `Could not ${what}: ${error.message}` : `Could not ${what}.`;
}
