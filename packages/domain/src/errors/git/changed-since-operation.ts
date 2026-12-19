import { DomainError } from '../domain-error';

/**
 * Why undoing an operation would cost somebody their work:
 *
 * - `commits`: the branch moved on since, so the undo would drop commits from it;
 * - `files`: files were edited, added or deleted since;
 * - `branch`: another branch is checked out than the operation left;
 * - `newer_operation`: the operation the user meant is no longer the latest one;
 * - `unknown`: there is no record of how the operation left the project, so nothing can be ruled out.
 */
export type ChangedSinceOperationReason = 'commits' | 'files' | 'branch' | 'newer_operation' | 'unknown';

/** One commit made after the operation. */
export interface CommitSinceOperation {
  /** The commit's full hash. */
  readonly hash: string;
  /** The author's name as git recorded it. */
  readonly authorName: string;
  /** The first line of its message. */
  readonly subject: string;
}

/** What happened in the project after an operation finished. The two lists hold the first few entries only. */
export interface ChangesSinceOperation {
  /** The weightiest kind of change found. */
  readonly reason: ChangedSinceOperationReason;
  /** The newest commits made since, newest first. */
  readonly commits: readonly CommitSinceOperation[];
  /** How many commits were made since in total. */
  readonly commitCount: number;
  /** Repository-relative paths whose content changed since, in path order. */
  readonly paths: readonly string[];
  /** How many paths changed since in total. */
  readonly pathCount: number;
}

/**
 * Raised when undoing a pull or branch switch would throw away work done after it: an undo puts the
 * project back to how it was before the operation, which no longer is only the operation's doing.
 * Nothing was changed.
 */
export class ChangedSinceOperationError extends DomainError {
  readonly name = 'ChangedSinceOperationError';

  /**
   * @param since - What happened since, for telling the user.
   */
  constructor(public readonly since: ChangesSinceOperation) {
    super('The project changed after the operation, so undoing it would lose work');
  }

  /**
   * Builds a refusal for which there is nothing to list.
   *
   * @param reason - Why the undo is refused.
   * @returns The refusal.
   */
  static because(reason: ChangedSinceOperationReason): ChangedSinceOperationError {
    return new ChangedSinceOperationError({ reason, commits: [], commitCount: 0, paths: [], pathCount: 0 });
  }
}
