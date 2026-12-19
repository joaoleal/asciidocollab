/**
 * Explains an undo the server refused because it would have lost work done after the pull or branch
 * switch: which commits or files are at stake, and what to do instead.
 */
import { parseChangesSinceOperation, type ChangesSinceOperationDto } from '@asciidocollab/shared';
import { ApiError } from '@/lib/api/transport';

/** How many changed files the sentence names before it counts the rest. */
const NAMED_PATHS = 3;

/** How to take single changes back without touching anybody's later work. */
const INSTEAD = 'History shows what each commit changed, so you can put single changes back by hand.';

/** Joins names the way a sentence does: "a", "a and b", "a, b and 4 more files". */
function listNames(names: readonly string[], total: number): string {
  const named = names.slice(0, NAMED_PATHS);
  const rest = total - named.length;
  const parts = rest > 0 ? [...named, `${rest} more ${rest === 1 ? 'file' : 'files'}`] : named;
  return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

/** Says what happened since, as the middle of a sentence. */
function whatHappened(since: ChangesSinceOperationDto, operation: string): string {
  const [latest] = since.commits;
  switch (since.reason) {
    case 'commits': {
      if (latest === undefined) return `the branch has moved on since this ${operation}`;
      return since.commitCount === 1
        ? `${latest.authorName} committed “${latest.subject}” after this ${operation}`
        : `${since.commitCount} commits were made after this ${operation}, the latest “${latest.subject}” by ${latest.authorName}`;
    }
    case 'files': {
      if (since.paths.length === 0) return `files changed after this ${operation}`;
      return `${listNames(since.paths, since.pathCount)} changed after this ${operation}`;
    }
    case 'branch': {
      return `another branch was checked out after this ${operation}`;
    }
    case 'newer_operation': {
      return `somebody pulled or switched branches after this ${operation}`;
    }
    default: {
      return `there is no record of how this ${operation} left the project, so later work can't be ruled out`;
    }
  }
}

/**
 * Turns a refused undo into what the user is told, when it was refused over work done since.
 *
 * @param caught - What the undo request was rejected with.
 * @param operation - What was to be undone, as a noun: "pull" or "branch switch".
 * @returns The explanation, or null when the refusal has another reason.
 */
export function describeChangedSince(caught: unknown, operation: string): string | null {
  if (!(caught instanceof ApiError) || caught.code !== 'changed_since_operation') return null;
  const since = parseChangesSinceOperation(caught.details);
  const happened = since === null ? `the project changed after this ${operation}` : whatHappened(since, operation);
  const lost = since?.reason === 'unknown' ? '' : ', and undoing would lose that work';
  return `Nothing was undone: ${happened}${lost}. ${INSTEAD}`;
}
