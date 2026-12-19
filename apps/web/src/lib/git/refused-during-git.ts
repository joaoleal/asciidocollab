import type { GitErrorCode } from '@asciidocollab/shared';

const IN_PROGRESS: GitErrorCode = 'git_operation_in_progress';

/** Told to a user whose change was not made because git was working in the same files. */
export const REFUSED_DURING_GIT_MESSAGE = 'Git is changing the files of this project. Try again in a moment.';

/**
 * Tells whether the server turned a change down only because git is at work in the project's files, so the
 * same change succeeds once git is done.
 *
 * @param error - What a request threw.
 * @returns True for that refusal.
 */
export function isRefusedDuringGit(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === IN_PROGRESS;
}
