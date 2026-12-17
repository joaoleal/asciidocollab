import { UserId } from '../../value-objects/ids/user-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import { GitOperationId } from '../../value-objects/ids/git-operation-id';
import { GitRepository } from '../../entities/git-repository';
import {
  GitCommitFlushEntry,
  GitMergeFileChange,
  GitMutationPort,
  GitFinishedOperation,
  GitMergeOutcome,
  GitRemotePort,
} from '../../ports/git/git-command-runner';
import { GitOperationRepository } from '../../ports/git/git-operation-repository';
import { GitRepositoryRepository } from '../../ports/project/git-repository.repository';
import { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import { CollaborationSessionRepository } from '../../ports/project/collaboration-session.repository';
import { DocumentRepository } from '../../ports/file-tree/document.repository';
import { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import { CollaborativeContentReader } from '../../ports/storage/collaborative-content-reader';
import { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import { UserRepository } from '../../ports/user/user.repository';
import { EditorPreferencesRepository } from '../../ports/user/editor-preferences.repository';
import { Logger } from '../../ports/observability/logger';
import { DomainError } from '../../errors/domain-error';
import { RepositoryNotConnectedError } from '../../errors/git/repository-not-connected';
import { LiveContentFlushFailedError } from '../../errors/git/live-content-flush-failed';
import { requireGitRole } from './git-role-guard';
import { resolveCommitAuthor } from './resolve-commit-author-email';
import { deriveSyncStatus } from './derive-sync-status';
import { resolveDownloadContentSource } from '../project/download-content-source';
import { recordAuditSuccess } from '../audit-recording';
import { AUDIT_GIT_PULL_PARTIALLY_APPLIED } from '../../audit-actions';
import {
  GitChangeReconcileResult,
  GitLandingOperation,
  GitReconcileAnomaly,
  LandingOptions,
  anomalyAuditMetadata,
} from './git-change-reconciler';
import { landCompletely } from './land-completely';
import { LandingUnfinishedError } from '../../errors/git/landing-unfinished';
import { GitSyncStatus } from '../../types/git-sync-status';
import { Result } from '../../types/result';
import { RequestContext } from '../../types/request-context';
import { serverUrlField } from './git-credential-identity';

/**
 * The one behaviour this use case needs from a change-set landing service: apply a clean merge's
 * file changes to a project. `GitChangeReconciler` satisfies this exactly, so depending on the
 * one-method interface keeps this a clean DI boundary — a test can hand over a plain stub without
 * reproducing the reconciler's collaborators, and this use case never reaches into how a merge is
 * landed.
 */
export interface FileChangeReconciler {
  /**
   * Applies a clean merge's landed file changes to the project's docs/live editors.
   *
   * @param projectId - The project the changes land into.
   * @param changes - The merge's landed file changes, in the order they should be applied.
   * @param operation - The git action the changes come from.
   * @param options - Whether an earlier run may have landed part of them, and whether to finish regardless.
   * @returns The reconciliation outcome on success; a `DomainError` when landing a change fails.
   */
  apply(
    projectId: ProjectId,
    changes: readonly GitMergeFileChange[],
    operation: GitLandingOperation,
    options?: LandingOptions,
  ): Promise<Result<GitChangeReconcileResult, DomainError>>;
}

/** What picking up an operation that an earlier worker left half-done needs to know. */
export interface ResumeOperationInput {
  /** The user who triggered the operation. */
  readonly actorId: UserId;
  /** The project it belongs to. */
  readonly projectId: ProjectId;
  /** The operation to pick up. */
  readonly operationId: GitOperationId;
  /**
   * True when it has been tried for long enough: a file that still can not be landed is then reported as
   * dropped, so that the project becomes usable again.
   */
  readonly settleForLess?: boolean;
  /** Request origin, captured into audit metadata. */
  readonly context?: RequestContext;
}

/**
 * Everything `PullChangesUseCase.execute` needs to pull a project's current branch from its remote.
 * Like `PushChanges`, this never touches the credential store — the git-worker run loop (for a
 * `PULL` `GitOperation`) has already loaded and decrypted the stored credential and hands the
 * plaintext token straight through here.
 */
export interface PullChangesInput {
  /** The user who triggered the pull. Must be at least an EDITOR on the project. */
  readonly actorId: UserId;
  /** The project whose current branch to pull. */
  readonly projectId: ProjectId;
  /**
   * The queued `PULL` operation this pull is running. A conflicted merge records its unresolved
   * files as `GitConflict` children of this operation.
   */
  readonly operationId: GitOperationId;
  /**
   * The plaintext access token to authenticate the fetch with. Passed straight through to
   * `GitCommandRunner.fetch` and never persisted or logged here.
   */
  readonly token: string;
  /**
   * The account username stored with the credential (a Bitbucket Data Center personal token's
   * owner), or null/omitted when there is none; ignored by providers that take no account username.
   */
  readonly accountUsername?: string | null;
  /**
   * The Bitbucket Data Center server base URL stored with the credential, or null/omitted when there
   * is none; forwarded so the runner may reach that user-named server.
   */
  readonly serverUrl?: string | null;
  /** Request origin, captured into audit metadata for a denial. */
  readonly context?: RequestContext;
}

/**
 * What a pull hands back. A clean merge reports the new local head and the paths it landed; a merge
 * left with conflicts reports the conflicting paths and leaves the operation awaiting resolution —
 * a conflict is an expected outcome of a pull, never an error.
 */
export type PullChangesResult =
  | {
      readonly status: 'merged';
      readonly headCommit: string;
      readonly changedPaths: readonly string[];
      /**
       * Drift anomalies the reconciler surfaced while landing the change-set (empty on a clean apply).
       * Carried out so the worker run loop can record them to the audit log and surface a count to the
       * user — most importantly the `content_dropped_folder_occupies_path` case, where a pulled change
       * was discarded and the user would otherwise have no way to know.
       */
      readonly anomalies: readonly GitReconcileAnomaly[];
    }
  | { readonly status: 'awaiting_conflict'; readonly conflictPaths: readonly string[] };

/**
 * Pulls a project's current branch from its remote: fetch, then a local three-way merge whose local
 * side reflects live collaborative content, then either land the clean change-set or record the
 * conflicts.
 *
 * Pull is an ASYNC LONG git action, like `PushChanges`: it runs from the git-worker queue, which
 * claims its `GitOperation` row as `RUNNING` before this use case executes. That claimed row IS the
 * project's single-flight guard for the duration of the pull, so this use case takes NO guard of its
 * own. It still self-gates role as defense-in-depth: membership can change between the route's
 * pre-enqueue check and the worker claiming the operation.
 *
 * Before fetching it captures the live collaborative text of every OPEN document and hands it to the
 * merge as the local side, so the merge reflects what collaborators currently see rather than the
 * stale bytes on disk — the same flush contract `CommitChanges` uses. Only active-session documents
 * are flushed; a dormant document already matches the working tree. If ANY open document's live read
 * fails, the whole pull is aborted before any fetch or merge, so a merge never mixes fresh live text
 * with a stale copy of a file that could not be read.
 */
export class PullChangesUseCase {
  /**
   * @param projectMemberRepo - Resolves the actor's role for the authorization check.
   * @param auditLogRepo - Records the authorization denial (via `requireGitRole`) and, on the success
   *   path, a `git.pull_partially_applied` entry when the reconciler hit drift. The terminal SUCCEEDED
   *   audit is still the git-worker run loop's job; this records only the reconciler anomalies, which
   *   the worker discards with the rest of the pull payload.
   * @param gitRepositoryRepo - Loads the project's repository link and writes it back after the merge.
   * @param gitOperationRepo - Records a `GitConflict` per conflicting file on a conflicted merge.
   * @param commandRunner - Runs the fetch and the merge.
   * @param fileNodeRepo - Resolves an open document's file node to build its flush entry.
   * @param documentRepo - Resolves an active session's document (and its file node) for the flush.
   * @param collaborativeContentReader - Reads a document's current live text.
   * @param collaborationSessionRepo - Names the documents with an active collaborative session to flush.
   * @param reconciler - Lands a clean merge's change-set into the project.
   * @param userRepo - Resolves the pulling user as the author of a merge commit the pull needs.
   * @param editorPreferencesRepo - Resolves whether that user commits under a private email address.
   * @param logger - Optional sink for best-effort audit-write failures.
   */
  constructor(
    private readonly projectMemberRepo: ProjectMemberRepository,
    private readonly auditLogRepo: AuditLogRepository,
    private readonly gitRepositoryRepo: GitRepositoryRepository,
    private readonly gitOperationRepo: GitOperationRepository,
    private readonly commandRunner: GitRemotePort & GitMutationPort,
    private readonly fileNodeRepo: FileNodeRepository,
    private readonly documentRepo: DocumentRepository,
    private readonly collaborativeContentReader: CollaborativeContentReader,
    private readonly collaborationSessionRepo: CollaborationSessionRepository,
    private readonly reconciler: FileChangeReconciler,
    private readonly userRepo: UserRepository,
    private readonly editorPreferencesRepo: EditorPreferencesRepository,
    private readonly logger?: Logger,
  ) {}

  /**
   * Pulls `input.projectId`'s current branch from its remote, using `input.token` to authenticate.
   *
   * @param input - The acting user, the project, the `PULL` operation, and the credential to fetch with.
   * @returns The merged result on a clean merge, or an awaiting-conflict result when the merge left
   *   files in conflict; a typed refusal otherwise —
   *   {@link InsufficientRoleError} when the actor is not at least an EDITOR,
   *   {@link RepositoryNotConnectedError} when the project has no connected repository,
   *   {@link LiveContentFlushFailedError} when an open document's live content could not be read (the
   *   pull is aborted before any fetch or merge),
   *   `RepositoryUnreachableError`/`AuthenticationFailedError` when the fetch could not
   *   reach the remote or the credential was rejected, or a `GitCommandFailedError` for any
   *   other fetch/merge failure. A {@link LandingUnfinishedError} says that the merge is done but has not
   *   reached the whole project: the operation must stay running, so that {@link resume} finishes it.
   */
  async execute(input: PullChangesInput): Promise<Result<PullChangesResult, DomainError>> {
    const resumed = await this.resume(input);
    if (!resumed.success) return resumed;
    if (resumed.value !== null) return { success: true, value: resumed.value };

    const roleCheck = await requireGitRole(
      this.projectMemberRepo,
      this.auditLogRepo,
      {
        actorId: input.actorId,
        projectId: input.projectId,
        requiredRole: 'editor',
        context: input.context,
      },
      this.logger,
    );
    if (!roleCheck.success) return roleCheck;

    const gitRepository = await this.gitRepositoryRepo.findByProjectId(input.projectId);
    if (gitRepository === null) {
      return { success: false, error: new RepositoryNotConnectedError() };
    }

    const pulled = await this.fetchAndMerge(input, gitRepository);
    if (!pulled.success) return pulled;
    const { outcome, remoteHead } = pulled.value;

    if (outcome.status === 'conflicted') {
      // Any recorded by a run that was cut short describe a state that no longer exists.
      await this.gitOperationRepo.clearConflicts(input.operationId);
      for (const conflict of outcome.conflicts) {
        await this.gitOperationRepo.createConflict({
          operationId: input.operationId,
          path: conflict.path,
          isBinary: conflict.isBinary,
        });
      }
      await this.refreshRow(gitRepository, 'CONFLICTED', remoteHead);
      // A conflict is not terminal — the worker loop records the AWAITING_CONFLICT transition, so
      // nothing is audited here.
      return {
        success: true,
        value: {
          status: 'awaiting_conflict',
          conflictPaths: outcome.conflicts.map((conflict) => conflict.path),
        },
      };
    }

    return this.land(input, gitRepository, outcome, remoteHead, {});
  }

  /**
   * Finishes or takes back a pull that an earlier run left half-done. Asks neither for a role nor for the
   * remote, because nothing may keep the project from getting out of that state.
   *
   * @param input - The operation to pick up.
   * @returns The finished pull, or null when it has to run from the start; a
   *   {@link LandingUnfinishedError} when the project is still half changed.
   */
  async resume(input: ResumeOperationInput): Promise<Result<PullChangesResult | null, DomainError>> {
    const interrupted = await this.commandRunner.finishInterrupted(input.projectId, input.operationId);
    if (!interrupted.success) return { success: false, error: new LandingUnfinishedError() };
    if (interrupted.value === null) return { success: true, value: null };
    const options = { resumed: true, settleForLess: input.settleForLess };
    if (interrupted.value.status === 'taken_back') {
      const { changes } = interrupted.value;
      const undone = await landCompletely(input.projectId, this.logger, () =>
        this.reconciler.apply(input.projectId, changes, 'undo', options),
      );
      return undone.success ? { success: true, value: null } : undone;
    }
    const gitRepository = await this.gitRepositoryRepo.findByProjectId(input.projectId);
    if (gitRepository === null) return { success: false, error: new RepositoryNotConnectedError() };
    return this.land(input, gitRepository, interrupted.value, gitRepository.lastKnownRemoteHead, options);
  }

  /** Brings the file tree, the documents and the repository link up to a merge that is done in git. */
  private async land(
    input: ResumeOperationInput,
    gitRepository: GitRepository,
    outcome: GitFinishedOperation,
    remoteHead: string | null,
    options: LandingOptions,
  ): Promise<Result<PullChangesResult, DomainError>> {
    // A clean merge folds the fetched remote-tracking ref into the local branch, so afterwards the
    // project is never BEHIND/DIVERGED — the remote is already incorporated. It is either level with
    // the remote (the merge fast-forwarded to `remoteHead`) or AHEAD of it, when the merge left local
    // commits the remote lacks: the user's own unpushed commits, folded in by a merge commit. (A pull
    // never commits the user's uncommitted work — that is shelved and re-applied as uncommitted.)
    // Deriving the status from the two head positions — rather than hardcoding UP_TO_DATE — keeps
    // those commits visible as "ahead, needs pushing" instead of hiding them until a later
    // remote-status refresh recomputes AHEAD.
    const ahead = outcome.headCommit === remoteHead ? 0 : 1;
    const landed = await landCompletely(input.projectId, this.logger, async () => {
      const applied = await this.reconciler.apply(input.projectId, outcome.changes, 'pull', options);
      if (!applied.success) return applied;
      await this.refreshRow(gitRepository, deriveSyncStatus(0, ahead), remoteHead);
      await this.gitOperationRepo.clearConflicts(input.operationId);
      return applied;
    });
    if (!landed.success) return landed;

    // The terminal SUCCEEDED transition is still audited by the git-worker run loop, not here. But a
    // reconciler that hit drift is the ONE success-path exception: the worker discards the pull payload,
    // so the anomalies would otherwise reach only the server log — invisible to the user, who has no log
    // access and no other way to learn a pulled change was auto-repaired or (folder-occupied) dropped.
    // Recording them here gives that user a durable, readable trail with the paths and how to recover.
    if (landed.value.anomalies.length > 0) {
      await this.recordAnomalyAudit(input, gitRepository, landed.value.anomalies);
    }

    return {
      success: true,
      value: {
        status: 'merged',
        headCommit: outcome.headCommit,
        changedPaths: landed.value.changedPaths,
        anomalies: landed.value.anomalies,
      },
    };
  }

  /** Brings the remote's commits in. */
  private async fetchAndMerge(
    input: PullChangesInput,
    gitRepository: GitRepository,
  ): Promise<Result<{ outcome: GitMergeOutcome; remoteHead: string | null }, DomainError>> {
    const flush = await this.buildFlush(input.projectId);
    if (!flush.success) return flush;

    const author = await resolveCommitAuthor(this.userRepo, this.editorPreferencesRepo, input.actorId);
    if (!author.success) return author;

    const fetched = await this.commandRunner.fetch(input.projectId, {
      remoteUrl: gitRepository.remoteUrl,
      token: input.token,
      username: gitRepository.provider.credentialUsername(input.accountUsername),
      ...serverUrlField(input.serverUrl),
      branch: gitRepository.currentBranch,
    });
    if (!fetched.success) return fetched;

    const merge = await this.commandRunner.merge(input.projectId, {
      branch: gitRepository.currentBranch,
      flush: flush.value,
      operationId: input.operationId,
      author: author.value,
    });
    return merge.success
      ? { success: true, value: { outcome: merge.value, remoteHead: fetched.value.remoteHead } }
      : merge;
  }

  /**
   * Records a `git.pull_partially_applied` audit entry naming every drift anomaly the reconciler
   * surfaced — its path, kind, whether the pulled content survived, and the user-readable message
   * (which, for a dropped change, carries the recovery instruction). Best-effort: an audit-write
   * failure never turns an already-landed pull into a failure.
   */
  private async recordAnomalyAudit(
    input: ResumeOperationInput,
    gitRepository: GitRepository,
    anomalies: readonly GitReconcileAnomaly[],
  ): Promise<void> {
    await recordAuditSuccess(
      this.auditLogRepo,
      {
        actorId: input.actorId,
        projectId: input.projectId,
        action: AUDIT_GIT_PULL_PARTIALLY_APPLIED,
        resourceType: 'GitRepository',
        resourceId: gitRepository.id.value,
        metadata: anomalyAuditMetadata(anomalies),
        context: input.context,
      },
      this.logger,
    );
  }

  /**
   * Captures the live collaborative text of every OPEN document as the merge's local side. Only
   * active-session documents are read (a dormant document already matches the working tree); a live
   * read that fails aborts the whole pull rather than merging against stale bytes.
   */
  private async buildFlush(
    projectId: ProjectId,
  ): Promise<Result<GitCommitFlushEntry[], LiveContentFlushFailedError>> {
    const flush: GitCommitFlushEntry[] = [];

    for (const documentId of await this.collaborationSessionRepo.findActiveDocumentIds(projectId)) {
      const document = await this.documentRepo.findById(documentId);
      if (!document) continue;

      const node = await this.fileNodeRepo.findById(document.fileNodeId);
      if (!node) continue;

      // Git paths carry no leading slash; a FilePath always begins with one — strip it.
      const gitPath = node.path.value.replace(/^\/+/, '');

      const source = await resolveDownloadContentSource(
        {
          documentRepo: this.documentRepo,
          collaborationSessionRepo: this.collaborationSessionRepo,
          collaborativeContentReader: this.collaborativeContentReader,
          logger: this.logger,
        },
        projectId,
        node,
        'fail',
      );

      if (source.kind === 'unavailable') {
        return { success: false, error: new LiveContentFlushFailedError(gitPath) };
      }
      if (source.kind === 'inline') {
        flush.push({ path: gitPath, content: source.bytes.toString('utf8') });
      }
    }

    return { success: true, value: flush };
  }

  /**
   * Rewrites the loaded repository link immutably after the merge, completing only the fields the
   * pull observed: the new sync status, the remote head the fetch reported, and the sync timestamp.
   * Every other field is carried over from the loaded row.
   */
  private async refreshRow(
    loaded: GitRepository,
    syncStatus: GitSyncStatus,
    remoteHead: string | null,
  ): Promise<void> {
    const updated = new GitRepository(
      loaded.id,
      loaded.projectId,
      loaded.provider,
      loaded.remoteUrl,
      loaded.credentialReference,
      loaded.currentBranch,
      syncStatus,
      loaded.defaultBranch,
      remoteHead,
      new Date(),
      loaded.createdAt,
      loaded.connectedByUserId,
    );
    await this.gitRepositoryRepo.save(updated);
  }
}
