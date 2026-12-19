import { LandingUnfinishedError } from '../../errors/git/landing-unfinished';
import { UserId } from '../../value-objects/ids/user-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import { GitOperationId } from '../../value-objects/ids/git-operation-id';
import { GitRepository } from '../../entities/git-repository';
import { GitOperation } from '../../entities/git-operation';
import { GitConflict } from '../../entities/git-conflict';
import { GitConflictResolutionChoice, GitMutationPort, GitResolveMergeOutcome } from '../../ports/git/git-command-runner';
import { GitOperationRepository } from '../../ports/git/git-operation-repository';
import { GitRepositoryRepository } from '../../ports/project/git-repository.repository';
import { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import { UserRepository } from '../../ports/user/user.repository';
import { EditorPreferencesRepository } from '../../ports/user/editor-preferences.repository';
import { CollaborativeWritebackFlusher } from '../../ports/storage/collaborative-writeback-flusher';
import { Logger } from '../../ports/observability/logger';
import { DomainError } from '../../errors/domain-error';
import { RepositoryNotConnectedError } from '../../errors/git/repository-not-connected';
import { NoConflictInProgressError } from '../../errors/git/no-conflict-in-progress';
import { UnresolvedConflictsError } from '../../errors/git/unresolved-conflicts';
import { ConflictsReopenedError } from '../../errors/git/conflicts-reopened';
import { ChangesNotSettledError } from '../../errors/git/changes-not-settled';
import { requireGitRole } from './git-role-guard';
import { resolveCommitAuthor } from './resolve-commit-author-email';
import { deriveSyncStatus } from './derive-sync-status';
import { FileChangeReconciler } from './pull-changes';
import { anomalyAuditMetadata } from './git-change-reconciler';
import { buildGitDriftSummary } from '../../types/git-drift-summary';
import { landCompletely } from './land-completely';
import { recordAuditSuccess } from '../audit-recording';
import { AUDIT_GIT_CONFLICTS_RESOLVED } from '../../audit-actions';
import { Result } from '../../types/result';
import { RequestContext } from '../../types/request-context';

/** Everything `CompleteMergeUseCase.execute` needs to complete a project's currently conflicted operation. */
export interface CompleteMergeInput {
  /** The user completing the operation. Must be at least an EDITOR on the project. */
  readonly actorId: UserId;
  /** The project whose awaiting conflict to complete. */
  readonly projectId: ProjectId;
  /** Request origin, captured into audit metadata for a denial. */
  readonly context?: RequestContext;
}

/** What a successful completion hands back. */
export interface CompleteMergeResult {
  /** Always `'resolved'` on success — there is no other success outcome. */
  readonly status: 'resolved';
  /** The completed operation. */
  readonly operationId: GitOperationId;
  /**
   * The commit the project ends on: the resolving merge commit for a completed `PULL`, the target
   * branch's own commit for a `BRANCH_SWITCH` (a switch never commits).
   */
  readonly headCommit: string;
}

type ResolvedOperation = Extract<GitResolveMergeOutcome, { status: 'resolved' }>;

/**
 * Completes a project's currently conflicted operation, once every one of its conflicts has a
 * recorded resolution. The project was left as it was when the conflict was found, so the pull or
 * switch is worked out again with the resolutions applied, and everything it changes (not only the
 * files that were in conflict) is reconciled into the project's docs/live editors exactly as a clean
 * pull/switch would. Uncommitted work stays uncommitted on top.
 *
 * People can keep editing while a conflict waits. Their pending edits are landed first so that they are
 * part of it, and a resolution made for content that has changed since is not used: those files become
 * unresolved again and the completion is refused with {@link ConflictsReopenedError}, leaving the
 * project untouched.
 *
 * Named generically (not "CompletePull") because it serves both conflict origins from one flow,
 * dispatching on the awaiting operation's `kind`.
 *
 * Runs SYNC (over the internal git RPC), not through the worker's poll/claim queue: the awaiting
 * operation already holds the project's single-flight slot, so this use case operates on that
 * EXISTING row (`AWAITING_CONFLICT → RUNNING → SUCCEEDED`) rather than enqueuing a new one. A failure
 * in git leaves the project as it was and moves the operation back to `AWAITING_CONFLICT`. Once git is
 * done there is no way back: when the result does not reach the whole project, the operation stays
 * `RUNNING`, and the git worker picks it up and finishes it.
 */
export class CompleteMergeUseCase {
  /**
   * @param projectMemberRepo - Resolves the actor's role for the authorization check.
   * @param auditLogRepo - Records the authorization denial and the successful completion.
   * @param gitRepositoryRepo - Loads the project's repository link and writes it back once completed.
   * @param gitOperationRepo - Locates the awaiting operation, its conflicts, and drives its transitions.
   * @param commandRunner - Finishes the pull or switch in git with the resolutions applied.
   * @param reconciler - Lands the completed change-set into the project's docs/live editors.
   * @param userRepo - Resolves the completing user as the resolving merge commit's author.
   * @param editorPreferencesRepo - Resolves whether that user commits under a private email address.
   * @param writebackFlusher - Lands the open documents' pending edits, so they take part in the result.
   * @param logger - Optional sink for best-effort audit-write failures.
   */
  constructor(
    private readonly projectMemberRepo: ProjectMemberRepository,
    private readonly auditLogRepo: AuditLogRepository,
    private readonly gitRepositoryRepo: GitRepositoryRepository,
    private readonly gitOperationRepo: GitOperationRepository,
    private readonly commandRunner: GitMutationPort,
    private readonly reconciler: FileChangeReconciler,
    private readonly userRepo: UserRepository,
    private readonly editorPreferencesRepo: EditorPreferencesRepository,
    private readonly writebackFlusher: CollaborativeWritebackFlusher,
    private readonly logger?: Logger,
  ) {}

  /**
   * Completes `input.projectId`'s currently awaiting conflicted operation.
   *
   * @param input - The acting user and the project.
   * @returns The completed operation's id and the commit the project ends on, on
   *   success; a typed refusal otherwise —
   *   `InsufficientRoleError` when the actor is not at least an EDITOR,
   *   {@link NoConflictInProgressError} when the project has no operation `AWAITING_CONFLICT`,
   *   {@link UnresolvedConflictsError} when at least one conflict still has no recorded resolution
   *   (no state change on this path),
   *   {@link RepositoryNotConnectedError} when the project has no connected repository,
   *   {@link ChangesNotSettledError} when pending edits could not be landed first,
   *   {@link ConflictsReopenedError} when files changed since they were resolved, or a
   *   `GitCommandFailedError` when completing it in git fails (the operation reverts to
   *   `AWAITING_CONFLICT`). `LandingUnfinishedError` means that it is completed in git and that the
   *   rest follows without anybody doing anything.
   */
  async execute(input: CompleteMergeInput): Promise<Result<CompleteMergeResult, DomainError>> {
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

    const operation = await this.gitOperationRepo.findActiveOperation(input.projectId);
    if (!operation || operation.state !== 'AWAITING_CONFLICT') {
      return { success: false, error: new NoConflictInProgressError() };
    }

    const conflicts = await this.gitOperationRepo.listConflicts(operation.id);
    if (conflicts.some((conflict) => !conflict.resolved)) {
      // Completion is blocked until every conflict is resolved: no state change, nothing landed.
      return { success: false, error: new UnresolvedConflictsError() };
    }

    const gitRepository = await this.gitRepositoryRepo.findByProjectId(input.projectId);
    if (gitRepository === null) {
      return { success: false, error: new RepositoryNotConnectedError() };
    }

    const transitioned = await this.gitOperationRepo.transition(operation.id, 'RUNNING');
    if (!transitioned.success) return transitioned;

    let completed: Result<ResolvedOperation, DomainError>;
    try {
      completed = await this.completeInGit(gitRepository, operation, conflicts, input.actorId);
    } catch (error) {
      await this.gitOperationRepo.transition(operation.id, 'AWAITING_CONFLICT');
      throw error;
    }
    if (!completed.success) {
      // Half done: the git worker goes on from here, which it only does for a running operation.
      if (completed.error instanceof LandingUnfinishedError) return completed;
      await this.gitOperationRepo.transition(operation.id, 'AWAITING_CONFLICT');
      return completed;
    }

    const { changes, headCommit, branch } = completed.value;
    const landed = await landCompletely(input.projectId, this.logger, async () => {
      const applied = await this.reconciler.apply(input.projectId, changes, 'conflict-resolution');
      if (!applied.success) return applied;
      await (operation.kind === 'PULL'
        ? this.refreshRowForPull(gitRepository, headCommit)
        : this.refreshRowForSwitch(gitRepository, branch));
      await this.gitOperationRepo.clearConflicts(operation.id);
      return applied;
    });
    if (!landed.success) return landed;
    // The pre-operation undo snapshot and its backup ref are DELIBERATELY retained here, not cleared:
    // a completed conflict resolution stays undoable (via `UndoPullUseCase`'s clean-succeeded Case B,
    // which finds this now-`SUCCEEDED` op and restores to its snapshot). It is the NEXT content op's
    // inline prune (`MergeConflictOps.pruneOtherBackupRefs`) — with the belt-and-braces undo-ref
    // sweep as backstop — that eventually removes this point, keeping exactly one retained undo point
    // per project. The GitConflict rows above are still cleared: they are this operation's resolved
    // conflict records, not the reusable undo snapshot.
    // Persist the same reconcile-drift summary a clean pull records on its SUCCEEDED row, built from
    // this landing's anomalies, so the polling user is warned that a pulled change was dropped —
    // exactly as the non-conflict pull path does. Null (a clean landing) leaves `driftSummary` unset.
    const driftSummary = buildGitDriftSummary(landed.value.anomalies);
    await this.gitOperationRepo.transition(operation.id, 'SUCCEEDED', driftSummary ? { driftSummary } : undefined);

    await recordAuditSuccess(
      this.auditLogRepo,
      {
        actorId: input.actorId,
        projectId: input.projectId,
        action: AUDIT_GIT_CONFLICTS_RESOLVED,
        resourceType: 'GitOperation',
        resourceId: operation.id.value,
        // Fold any reconciler drift into this completion's audit so the user (no log access) can see
        // which pulled paths were auto-repaired or — folder-occupied — dropped, exactly as a clean pull
        // records via `git.pull_partially_applied`.
        metadata: { kind: operation.kind, ...anomalyAuditMetadata(landed.value.anomalies) },
        context: input.context,
      },
      this.logger,
    );

    return {
      success: true,
      value: { status: 'resolved', operationId: operation.id, headCommit },
    };
  }

  /** Lands pending edits, finishes the operation in git, and re-opens whatever no longer has an answer. */
  private async completeInGit(
    gitRepository: GitRepository,
    operation: GitOperation,
    conflicts: readonly GitConflict[],
    actorId: UserId,
  ): Promise<Result<ResolvedOperation, DomainError>> {
    const { projectId } = gitRepository;
    const flushed = await this.writebackFlusher.flushPendingWritebacks(projectId, { forRunningGitAction: true });
    if (!flushed.success) return { success: false, error: new ChangesNotSettledError() };

    const resolutions = conflicts.map((conflict) => ({
      path: conflict.path,
      // Every conflict is confirmed resolved before this runs — `resolution` is never null here.
      resolution: conflict.resolution!,
    }));
    const outcome =
      operation.kind === 'PULL'
        ? await this.resolvePull(gitRepository, operation.id, resolutions, actorId)
        : await this.commandRunner.resolveSwitch(projectId, { operationId: operation.id, resolutions });
    if (!outcome.success) return outcome;
    if (outcome.value.status === 'resolved') return { success: true, value: outcome.value };

    for (const { path, isBinary } of outcome.value.conflicts) {
      await this.gitOperationRepo.createConflict({ operationId: operation.id, path, isBinary });
    }
    return { success: false, error: new ConflictsReopenedError() };
  }

  private async resolvePull(
    gitRepository: GitRepository,
    operationId: GitOperationId,
    resolutions: readonly GitConflictResolutionChoice[],
    actorId: UserId,
  ): Promise<Result<GitResolveMergeOutcome, DomainError>> {
    const author = await resolveCommitAuthor(this.userRepo, this.editorPreferencesRepo, actorId);
    if (!author.success) return author;
    return this.commandRunner.resolveMerge(gitRepository.projectId, {
      branch: gitRepository.currentBranch,
      operationId,
      resolutions,
      author: author.value,
    });
  }

  /**
   * Rewrites the loaded repository link after a completed `PULL` — the same shape
   * `PullChangesUseCase` writes on a clean merge. Completing a conflicted pull normally creates a
   * resolving merge commit the remote does not have, leaving the branch AHEAD; only when the re-run
   * merge fast-forwarded (the remote resolved itself) is it UP_TO_DATE. The observed remote head is
   * the one fetched when the conflict was detected, preserved on the CONFLICTED row's
   * `lastKnownRemoteHead` — NOT the local resolving commit, which the remote lacks. Every other field
   * is carried over from the loaded row.
   */
  private async refreshRowForPull(loaded: GitRepository, headCommit: string): Promise<void> {
    const remoteHead = loaded.lastKnownRemoteHead;
    const ahead = remoteHead !== null && headCommit === remoteHead ? 0 : 1;
    const updated = new GitRepository(
      loaded.id,
      loaded.projectId,
      loaded.provider,
      loaded.remoteUrl,
      loaded.credentialReference,
      loaded.currentBranch,
      deriveSyncStatus(0, ahead),
      loaded.defaultBranch,
      // The observed remote head fetched at conflict detection — left null when none was recorded.
      // Never the local resolving `headCommit`, which the remote lacks (see this method's JSDoc).
      remoteHead,
      new Date(),
      loaded.createdAt,
      loaded.connectedByUserId,
    );
    await this.gitRepositoryRepo.save(updated);
  }

  /**
   * Rewrites the loaded repository link after a completed `BRANCH_SWITCH`, exactly as a clean switch
   * does: the project is on the target branch only now, and what the remote has for it is unknown until
   * the next fetch.
   */
  private async refreshRowForSwitch(loaded: GitRepository, branch: string): Promise<void> {
    const updated = new GitRepository(
      loaded.id,
      loaded.projectId,
      loaded.provider,
      loaded.remoteUrl,
      loaded.credentialReference,
      branch,
      'UP_TO_DATE',
      loaded.defaultBranch,
      null,
      loaded.lastSyncAt,
      loaded.createdAt,
      loaded.connectedByUserId,
    );
    await this.gitRepositoryRepo.save(updated);
  }
}
