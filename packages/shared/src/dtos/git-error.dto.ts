/** @file The typed, non-leaky error vocabulary for git repository sync operations (wire codes). */

/**
 * The closed set of git-sync error categories that cross the API boundary. Each
 * maps to a fixed HTTP status and carries no internal detail (Security
 * Constitution). The domain expresses these as `DomainError` subclasses; this
 * union is the on-the-wire code the client can branch on.
 */
export type GitErrorCode =
  | 'repository_unreachable'
  | 'authentication_failed'
  | 'connection_expired'
  | 'already_connected'
  | 'non_fast_forward'
  | 'merge_conflict'
  | 'git_operation_in_progress'
  | 'insufficient_role'
  | 'nothing_staged'
  | 'empty_commit_message'
  | 'remote_already_initialized'
  | 'remote_history_rewritten'
  | 'unresolved_conflicts'
  | 'nothing_to_undo'
  | 'commit_already_pushed'
  | 'repository_too_large'
  | 'remote_host_not_allowed'
  | 'remote_host_private_address'
  | 'remote_access_denied'
  | 'remote_push_denied'
  | 'remote_repository_not_found'
  | 'remote_requires_https'
  | 'remote_url_has_credentials'
  | 'remote_address_not_permitted'
  | 'datacenter_servers_disabled'
  | 'not_bitbucket_datacenter_server'
  | 'needs_reattach'
  | 'changes_outdated'
  | 'changes_not_settled'
  | 'changed_since_operation'
  | 'conflicts_reopened'
  | 'landing_unfinished'
  | 'branch_exists_on_remote'
  | 'repository_has_reserved_names';

/** The exhaustive, stable set of typed git-sync error codes. */
export const GIT_ERROR_CODES: readonly GitErrorCode[] = [
  'repository_unreachable',
  'authentication_failed',
  'connection_expired',
  'already_connected',
  'non_fast_forward',
  'merge_conflict',
  'git_operation_in_progress',
  'insufficient_role',
  'nothing_staged',
  'empty_commit_message',
  'remote_already_initialized',
  'remote_history_rewritten',
  'unresolved_conflicts',
  'nothing_to_undo',
  'commit_already_pushed',
  'repository_too_large',
  'remote_host_not_allowed',
  'remote_host_private_address',
  'remote_access_denied',
  'remote_push_denied',
  'remote_repository_not_found',
  'remote_requires_https',
  'remote_url_has_credentials',
  'remote_address_not_permitted',
  'datacenter_servers_disabled',
  'not_bitbucket_datacenter_server',
  'needs_reattach',
  'changes_outdated',
  'changes_not_settled',
  'changed_since_operation',
  'conflicts_reopened',
  'landing_unfinished',
  'branch_exists_on_remote',
  'repository_has_reserved_names',
];

/** Narrows an arbitrary string to a {@link GitErrorCode}. */
export function isGitErrorCode(value: string): value is GitErrorCode {
  const codes: readonly string[] = GIT_ERROR_CODES;
  return codes.includes(value);
}

/** A typed git-sync error as returned in the API error envelope. */
export interface GitErrorDto {
  /** The stable, non-leaky error category. */
  code: GitErrorCode;
  /** A human-readable message safe to show to the client. */
  message: string;
}

/** Why undoing a pull or branch switch was refused; the closed set behind {@link ChangesSinceOperationDto.reason}. */
const CHANGED_SINCE_REASONS = ['commits', 'files', 'branch', 'newer_operation', 'unknown'] as const;

/** One of the kinds of change that makes undoing an operation cost somebody their work. */
export type ChangedSinceReason = (typeof CHANGED_SINCE_REASONS)[number];

/**
 * What happened in a project after a pull or branch switch, carried as the `details` of a
 * `changed_since_operation` refusal. The lists hold the first few entries; the counts cover them all.
 */
export interface ChangesSinceOperationDto {
  /** The weightiest kind of change found. */
  reason: ChangedSinceReason;
  /** The newest commits made since, newest first. */
  commits: { hash: string; authorName: string; subject: string }[];
  /** How many commits were made since in total. */
  commitCount: number;
  /** Project-relative paths whose content changed since. */
  paths: string[];
  /** How many paths changed since in total. */
  pathCount: number;
}

function isKeyed(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Reads a {@link ChangesSinceOperationDto} out of an unvalidated payload.
 *
 * @param value - What arrived over the wire.
 * @returns The validated details, or null when the payload has another shape.
 */
export function parseChangesSinceOperation(value: unknown): ChangesSinceOperationDto | null {
  if (!isKeyed(value)) return null;
  const { commitCount, pathCount } = value;
  const reason = CHANGED_SINCE_REASONS.find((known) => known === value.reason);
  if (reason === undefined || typeof commitCount !== 'number' || typeof pathCount !== 'number') return null;
  if (!Array.isArray(value.commits) || !Array.isArray(value.paths)) return null;
  const commits: ChangesSinceOperationDto['commits'] = [];
  for (const commit of value.commits) {
    if (!isKeyed(commit)) return null;
    const { hash, authorName, subject } = commit;
    if (typeof hash !== 'string' || typeof authorName !== 'string' || typeof subject !== 'string') return null;
    commits.push({ hash, authorName, subject });
  }
  const paths: string[] = [];
  for (const path of value.paths) {
    if (typeof path !== 'string') return null;
    paths.push(path);
  }
  return { reason, commits, commitCount, paths, pathCount };
}
