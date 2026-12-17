import { ProjectId } from '../../value-objects/ids/project-id';
import { GitRepositoryRepository } from '../../ports/project/git-repository.repository';
import { GitIgnoredListing, GitPendingChange, GitReadPort } from '../../ports/git/git-command-runner';
import { GitSyncStatus } from '../../types/git-sync-status';
import { DomainError } from '../../errors/domain-error';
import { RepositoryNotConnectedError } from '../../errors/git/repository-not-connected';
import { Logger } from '../../ports/observability/logger';
import { CollaborativeWritebackFlusher } from '../../ports/storage/collaborative-writeback-flusher';
import { Result } from '../../types/result';
import type { GitIgnoreRules } from '../../ports/git/git-ignore-rules';
import type { GitOperationRepository } from '../../ports/git/git-operation-repository';

/** What brings the managed `.gitignore` up to date before the status is read. */
export interface GitStatusIgnoreRulesRefresh {
  /** Reads and writes the project's managed `.gitignore`. */
  readonly rules: GitIgnoreRules;
  /** The project's single-flight guard the write runs under. */
  readonly guard: Pick<GitOperationRepository, 'withGuard'>;
}

/** Everything `GetGitStatusUseCase.execute` needs to read a project's working-tree status. */
export interface GetGitStatusInput {
  /** The project whose working tree to read. */
  readonly projectId: ProjectId;
  /** Also list the ignored paths. Off by default: it costs a second walk of the working tree. */
  readonly includeIgnored?: boolean;
}

/**
 * A project's git working-tree status: its current branch, its classified pending changes, and
 * its last-observed sync standing relative to the remote. Purely a local, live read — it carries
 * no ahead/behind counts (those are a numeric comparison against the remote, a separate use case)
 * and `syncStatus` is whatever the `GitRepository` row last recorded, not re-derived here.
 */
export interface GetGitStatusResult {
  /** The currently checked-out branch, as observed on the live working tree. */
  readonly currentBranch: string;
  /** Every pending (uncommitted) change, classified by kind and by staged/unstaged/untracked state. */
  readonly changes: readonly GitPendingChange[];
  /** The repository's synchronisation standing relative to its remote, as last observed. */
  readonly syncStatus: GitSyncStatus;
  /**
   * The connected hosting provider's stored name (e.g. `'bitbucket-datacenter'`) — a plain string,
   * not the `GitProvider` value object, because this result is serialized as-is onto the wire.
   */
  readonly provider: string;
  /** The remote's default branch, or null if not yet known. */
  readonly defaultBranch: string | null;
  /** The last remote commit hash observed for the repository's current branch, or null if not yet known. */
  readonly lastKnownRemoteHead: string | null;
  /** Timestamp of the last successful synchronisation, or null if never synced. */
  readonly lastSyncAt: Date | null;
  /** The ignored paths — present only when the input asked for them with `includeIgnored`. */
  readonly ignored?: GitIgnoredListing;
}

/**
 * Reads a project's git working-tree status: the current branch and every pending change (each
 * classified by kind and by staged/unstaged/untracked/conflicted state), combined with the
 * project's `GitRepository` sync metadata.
 *
 * Read-only and lock-free — this is a short, local working-tree read, not a mutating git action,
 * so it takes no single-flight guard and enforces no role beyond what the calling route requires.
 * It always reads the live working tree; it never substitutes a last-known status for one held up
 * by a concurrent mutating operation — that routing, if any, belongs to the caller that dispatches
 * this use case, not to the use case itself.
 *
 * Before the read it flushes the project's pending collaborative write-backs (when a flusher is
 * wired), because the working tree only receives a live edit once the collaboration server's
 * debounced write-back fires: without the flush, status read seconds after typing reported nothing
 * to commit. The flush is best-effort — a failure is logged and the status is still read, since a
 * slightly stale status is better than none.
 */
export class GetGitStatusUseCase {
  /**
   * @param gitRepositoryRepo - Loads the project's repository link and its sync metadata.
   * @param commandRunner - Reads the live working tree's branch and pending changes.
   * @param logger - Optional sink for best-effort diagnostics.
   * @param writebackFlusher - Optional flusher that lands the project's pending live edits in the
   *   working tree before it is read.
   * @param ignoreRules - Optional refresh of the managed `.gitignore`, so ignore patterns the owner
   *   saved take effect on the next status read. Written only under the project's guard; a busy
   *   project is read as it is and refreshed on a later read.
   */
  constructor(
    private readonly gitRepositoryRepo: GitRepositoryRepository,
    private readonly commandRunner: GitReadPort,
    private readonly logger?: Logger,
    private readonly writebackFlusher?: CollaborativeWritebackFlusher,
    private readonly ignoreRules?: GitStatusIgnoreRulesRefresh,
  ) {}

  /**
   * Reads the working-tree status for `input.projectId`.
   *
   * @param input - The project whose status to read.
   * @returns The working-tree status and repository sync metadata on success; a
   *   {@link RepositoryNotConnectedError} when the project has no repository link, or the
   *   {@link GitCommandFailedError} the working-tree read itself fails with.
   */
  async execute(input: GetGitStatusInput): Promise<Result<GetGitStatusResult, DomainError>> {
    const repository = await this.gitRepositoryRepo.findByProjectId(input.projectId);
    if (repository === null) {
      return { success: false, error: new RepositoryNotConnectedError() };
    }

    if (this.writebackFlusher) {
      const flushed = await this.writebackFlusher.flushPendingWritebacks(input.projectId);
      if (!flushed.success) {
        this.logger?.warn('Could not flush pending collaborative write-backs before reading git status; it may omit edits made in the last few seconds', {
          projectId: input.projectId.value,
          error: flushed.error.message,
        });
      }
    }

    await this.refreshIgnoreRules(input.projectId);

    const statusResult = await this.commandRunner.getStatus(input.projectId, {
      includeIgnored: input.includeIgnored === true,
    });
    if (!statusResult.success) return statusResult;

    return {
      success: true,
      value: {
        currentBranch: statusResult.value.currentBranch,
        changes: statusResult.value.changes,
        syncStatus: repository.syncStatus,
        provider: repository.provider.value,
        defaultBranch: repository.defaultBranch,
        lastKnownRemoteHead: repository.lastKnownRemoteHead,
        lastSyncAt: repository.lastSyncAt,
        ...(statusResult.value.ignored === undefined ? {} : { ignored: statusResult.value.ignored }),
      },
    };
  }

  /** Brings the managed `.gitignore` up to date when the saved patterns changed; never fails the read. */
  private async refreshIgnoreRules(projectId: ProjectId): Promise<void> {
    if (this.ignoreRules === undefined) return;
    const { rules, guard } = this.ignoreRules;
    if (await rules.ignoreRulesAreCurrent(projectId)) return;
    const written = await guard.withGuard(projectId, () => rules.writeIgnoreRules(projectId));
    const failure = written.success ? (written.value.success ? null : written.value.error) : null;
    if (failure !== null) {
      this.logger?.warn('Could not bring the managed .gitignore up to date before reading git status', {
        projectId: projectId.value,
        error: failure.message,
      });
    }
  }
}
