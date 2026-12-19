import { isRefusedDuringGit, REFUSED_DURING_GIT_MESSAGE } from '@/lib/git/refused-during-git';

const UNREACHABLE_MESSAGE = 'The server could not be reached. Check your connection and try again.';
const UNEXPLAINED_MESSAGE = 'The references could not be renamed. Try again in a moment.';

/**
 * Says in the author's words why the server did not carry out a rename. A refusal that the server explains
 * (a name that is taken, a missing permission) is passed on; a server fault is not, since its text helps nobody.
 *
 * @param error - What the rename request threw.
 * @returns The sentence to show beside the offer.
 */
export function renameFailureMessage(error: unknown): string {
  if (isRefusedDuringGit(error)) return REFUSED_DURING_GIT_MESSAGE;
  // `fetch` reports a connection that failed as a TypeError.
  if (error instanceof TypeError) return UNREACHABLE_MESSAGE;
  const explained =
    error instanceof Error &&
    'status' in error && typeof error.status === 'number' && error.status < 500 &&
    'code' in error && error.code !== 'REFACTORING_ERROR';
  return explained ? error.message : UNEXPLAINED_MESSAGE;
}
