import { createHash } from 'crypto';
import { ProjectId } from '../../value-objects/ids/project-id';
import {
  GitContentState,
  GitPendingChange,
  GitPendingChangeType,
  GitReadPort,
} from '../../ports/git/git-command-runner';
import { CollaborativeWritebackFlusher } from '../../ports/storage/collaborative-writeback-flusher';
import { Logger } from '../../ports/observability/logger';
import { DomainError } from '../../errors/domain-error';
import { isCommitHash } from '../../value-objects/git/commit-hash';
import { isProjectContentPath } from '../../value-objects/files/repository-path';
import { ValidationError } from '../../errors/common/validation-error';
import { ChangesNotSettledError } from '../../errors/git/changes-not-settled';
import { Result } from '../../types/result';

/** Which uncommitted changes a discard or restore is about. */
export interface DiscardScope {
  /**
   * Restoring one file from an earlier commit, instead of discarding every uncommitted change back
   * to the last one. Only that file's own changes are then at stake.
   */
  readonly restore?: {
    /** The file to restore, repository-relative. */
    readonly path: string;
    /** The commit whose content replaces it. */
    readonly fromCommit: string;
  };
}

/** One uncommitted change a discard or restore would throw away. */
export interface DiscardableChange {
  /** Repository-relative path of the file as it stands now. */
  readonly path: string;
  /** The path it was renamed or copied from, when it was. */
  readonly previousPath?: string;
  /** What the change is relative to the last commit. */
  readonly changeType: GitPendingChangeType;
  /** True for a file git has never recorded: discarding it deletes the only copy. */
  readonly untracked: boolean;
}

/** Everything a discard would throw away, and the proof of exactly which state that was read from. */
export interface DiscardPlan {
  /** Every change at stake, in path order. */
  readonly changes: readonly DiscardableChange[];
  /**
   * Digest over the checked-out commit, each change's path and kind, and each file's content. It
   * differs as soon as any of them does, so presenting it proves which list was reviewed.
   */
  readonly fingerprint: string;
}

/** What {@link readDiscardPlan} reads through. */
export interface DiscardPlanSources {
  /** Reads the pending changes and the state of the files they touch. */
  readonly commandRunner: GitReadPort;
  /** Lands the open documents' not-yet-persisted edits in the working tree first. */
  readonly writebackFlusher: CollaborativeWritebackFlusher;
  /**
   * Whether the caller holds the project's git guard, so that pending edits may be landed although a git
   * action (its own) is running.
   */
  readonly holdsProject?: boolean;
  /** Optional sink for why a plan could not be read. */
  readonly logger?: Logger;
}

/** Orders two paths by UTF-16 code unit, so the fingerprint never depends on git's output order. */
function byPath(left: DiscardableChange, right: DiscardableChange): number {
  if (left.path === right.path) return 0;
  return left.path < right.path ? -1 : 1;
}

/**
 * Describes a pending change relative to the last COMMIT. A path that is staged and then edited
 * again is reported twice by git, the second time only relative to the index: what a discard throws
 * away is the whole of it, so the staged side's kind (a new or renamed file) wins.
 */
function toDiscardable(change: GitPendingChange, staged: GitPendingChange | undefined): DiscardableChange {
  if (staged?.changeType === 'removed') return { path: change.path, changeType: 'modified', untracked: false };
  const describedByStaged =
    staged !== undefined &&
    staged.changeType !== 'modified' &&
    !(staged.changeType === 'added' && change.changeType === 'removed');
  const basis = describedByStaged ? staged : change;
  return {
    path: change.path,
    ...(basis.previousPath === undefined ? {} : { previousPath: basis.previousPath }),
    changeType: basis.changeType,
    untracked: change.state === 'untracked',
  };
}

/** Picks the changes the scope puts at stake, one entry per path, in path order. */
function changesInScope(changes: readonly GitPendingChange[], scope: DiscardScope): DiscardableChange[] {
  const staged = new Map(changes.filter((change) => change.state === 'staged').map((change) => [change.path, change]));
  const picked = new Map<string, DiscardableChange>();
  for (const change of changes) {
    // A path ending in a slash is another repository nested in this one: its files are not the
    // project's, and nothing here could bring them back, so it is never offered for discarding.
    if (change.path.endsWith('/')) continue;
    const inScope =
      scope.restore === undefined
        ? change.state === 'unstaged' || change.state === 'untracked'
        : change.path === scope.restore.path || change.previousPath === scope.restore.path;
    if (!inScope || picked.has(change.path)) continue;
    picked.set(change.path, toDiscardable(change, staged.get(change.path)));
  }
  return [...picked.values()].toSorted(byPath);
}

/**
 * Every path a discard of the given change must restore: its own and, for a rename, the path it came
 * from, so the old file comes back when the new one goes. A copy's source is not part of the change.
 *
 * @param change - The change being discarded.
 * @returns The repository-relative paths to restore.
 */
export function pathsToRestore(change: DiscardableChange): string[] {
  return change.changeType === 'renamed' && change.previousPath !== undefined
    ? [change.path, change.previousPath]
    : [change.path];
}

/** Digests everything that, if it changed, would make the reviewed list wrong. */
function fingerprintOf(
  branch: string,
  content: GitContentState,
  changes: readonly DiscardableChange[],
  scope: DiscardScope,
): string {
  const rows = changes.map((change) => [
    change.path,
    change.previousPath ?? null,
    change.changeType,
    change.untracked,
    pathsToRestore(change).map((path) => content.digests.get(path) ?? null),
  ]);
  const restore = scope.restore === undefined ? null : [scope.restore.path, scope.restore.fromCommit, content.digests.get(scope.restore.path) ?? null];
  return createHash('sha256')
    .update(JSON.stringify([branch, content.headCommit, restore, rows]))
    .digest('hex');
}

/**
 * Refuses a restore that does not name a file of the project and a bare commit hash. Nothing a restore
 * names may lie in `.git` or `.collab`, or be written any other way than git itself would write it.
 */
function checkRestoreRequest(restore: NonNullable<DiscardScope['restore']>): ValidationError | null {
  if (!isCommitHash(restore.fromCommit)) return new ValidationError('The commit must be given as a commit hash.');
  if (!isProjectContentPath(restore.path)) return new ValidationError('The path does not name a file of the project.');
  return null;
}

/**
 * Refuses to restore a file its commit does not have. There is nothing to restore it to, and it must
 * never be taken to mean that the present file should go.
 */
async function checkFileIsInCommit(
  commandRunner: GitReadPort,
  projectId: ProjectId,
  restore: NonNullable<DiscardScope['restore']>,
): Promise<DomainError | null> {
  const versions = await commandRunner.readFileVersions(projectId, {
    path: restore.path,
    commit: restore.fromCommit,
    maxBytes: 0,
  });
  if (!versions.success) return versions.error;
  return versions.value.new.kind === 'absent' ? new ValidationError('The file does not exist in that commit.') : null;
}

/**
 * Reads the complete list of changes a discard or restore would throw away, with its fingerprint.
 *
 * The open documents' pending edits are landed in the working tree first. Unlike a status read,
 * which shows a slightly stale answer rather than none, this one is refused when they cannot be: a
 * list that may be missing something must never be what somebody confirms an irreversible action on.
 *
 * Used both to show the list and, again, under the project's guard just before acting on it.
 *
 * @param sources - The readers to use.
 * @param projectId - The project whose working tree to read.
 * @param scope - Whether every change is at stake, or one file's.
 * @returns The plan; a {@link ValidationError} when a restore does not name a commit by its hash, a file
 *   of the project, or a file that commit has, a {@link ChangesNotSettledError} when pending edits could not be landed first,
 *   or the error the working-tree read failed with.
 */
export async function readDiscardPlan(
  sources: DiscardPlanSources,
  projectId: ProjectId,
  scope: DiscardScope,
): Promise<Result<DiscardPlan, DomainError>> {
  if (scope.restore !== undefined) {
    const refusal =
      checkRestoreRequest(scope.restore) ??
      (await checkFileIsInCommit(sources.commandRunner, projectId, scope.restore));
    if (refusal !== null) return { success: false, error: refusal };
  }

  const flushed = await sources.writebackFlusher.flushPendingWritebacks(projectId, { forRunningGitAction: sources.holdsProject });
  if (!flushed.success) {
    sources.logger?.warn('Could not land pending collaborative edits; refusing to list the changes a discard would lose', {
      projectId: projectId.value,
      error: flushed.error.message,
    });
    return { success: false, error: new ChangesNotSettledError() };
  }

  const status = await sources.commandRunner.getStatus(projectId);
  if (!status.success) return status;

  const changes = changesInScope(status.value.changes, scope);
  const paths = new Set(changes.flatMap((change) => pathsToRestore(change)));
  if (scope.restore !== undefined) paths.add(scope.restore.path);

  const content = await sources.commandRunner.readContentState(projectId, [...paths]);
  if (!content.success) return content;

  return {
    success: true,
    value: { changes, fingerprint: fingerprintOf(status.value.currentBranch, content.value, changes, scope) },
  };
}
