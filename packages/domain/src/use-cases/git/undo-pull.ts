import { UserId } from '../../value-objects/ids/user-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import { GitOperationId } from '../../value-objects/ids/git-operation-id';
import { GitOperationKind } from '../../types/git-operation-kind';
import { GitOperation } from '../../entities/git-operation';
import { GitRepository } from '../../entities/git-repository';
import { GitMutationPort, GitReadPort } from '../../ports/git/git-command-runner';
import { GitOperationRepository } from '../../ports/git/git-operation-repository';
import { GitRepositoryRepository } from '../../ports/project/git-repository.repository';
import { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import { CollaborativeWritebackFlusher } from '../../ports/storage/collaborative-writeback-flusher';
import { ConflictStageStore, ConflictUndoSnapshot } from '../../ports/git/conflict-stage-store';
import { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import { Logger } from '../../ports/observability/logger';
import { GitSyncStatus } from '../../types/git-sync-status';
import { DomainError } from '../../errors/domain-error';
import { RepositoryNotConnectedError } from '../../errors/git/repository-not-connected';
import { ChangedSinceOperationError } from '../../errors/git/changed-since-operation';
import { ChangesNotSettledError } from '../../errors/git/changes-not-settled';
import { GitCommandFailedError } from '../../errors/git/git-command-failed';
import { LandingUnfinishedError } from '../../errors/git/landing-unfinished';
import { NothingToUndoError } from '../../errors/git/nothing-to-undo';
import { requireGitRole } from './git-role-guard';
import { deriveSyncStatus } from './derive-sync-status';
import { FileChangeReconciler, ResumeOperationInput } from './pull-changes';
import { landCompletely } from './land-completely';
import { buildGitDriftSummary } from '../../types/git-drift-summary';
import { GitReconcileAnomaly, LandingOptions, anomalyAuditMetadata } from './git-change-reconciler';
import { recordAuditSuccess } from '../audit-recording';
import { AUDIT_GIT_PULL_UNDONE } from '../../audit-actions';
import { Result } from '../../types/result';
import { RequestContext } from '../../types/request-context';

/** Everything `UndoPullUseCase.execute` needs to undo a project's most recent pull. */
export interface UndoPullInput {
  /** The user undoing the pull. Must be at least an EDITOR on the project. */
  readonly actorId: UserId;
  /** The project whose most recent pull to undo. */
  readonly projectId: ProjectId;
  /**
   * The operation the user means to undo, when the caller knows it. Anyone can start the next pull or
   * switch, so without it an undo offered for one operation could take back somebody else's; with it,
   * that is refused. Absent, the most recent undoable operation is meant.
   */
  readonly operationId?: GitOperationId;
  /** Request origin, captured into audit metadata for a denial. */
  readonly context?: RequestContext;
}

/** What a successful undo hands back. */
export interface UndoPullResult {
  /** The pull operation that was undone. */
  readonly operationId: GitOperationId;
  /** The commit the working tree was restored to (the pull's pre-operation `HEAD`). */
  readonly headCommit: string;
}

/**
 * The operation kinds whose worker handler can leave a project `AWAITING_CONFLICT`
 * (`pull-handler.ts` / `switch-branch-handler.ts`, via the `awaitingConflict` outcome the worker
 * loop turns into that transition). `CONTENT_CHANGING_GIT_OPERATION_KINDS` also includes `IMPORT`,
 * but an import clones fresh into an empty project — it never merges or stashes onto existing
 * content, so it can never conflict and never reaches this state. Gating on this narrower set
 * (rather than trusting `state === 'AWAITING_CONFLICT'` alone) keeps a stray/future kind that
 * somehow carries that state from being silently undone here; it falls through to the
 * clean-succeeded path below instead, where it is refused as nothing to undo.
 */
const UNDOABLE_AWAITING_CONFLICT_KINDS: readonly GitOperationKind[] = ['PULL', 'BRANCH_SWITCH'];

/**
 * How many of the project's most-recent content ops Case B scans to find the one to undo — the
 * newest that SUCCEEDED and still has a retained snapshot. Matches the undo-ref sweeper's own
 * keep-selection lookback (`KEEP_LOOKBACK`), so undo reaches exactly the undo point the sweeper
 * preserves: a later FAILED pull/switch (whose orphaned snapshot the failure path cleaned up, or
 * which never recorded one) is scanned PAST rather than hiding an earlier valid undo point.
 */
const UNDO_LOOKBACK = 10;

/**
 * Undoes a project's most recent conflicted pull/switch, or its most recent cleanly-succeeded
 * pull, restoring the working tree (and the docs/live editors it lands into) to the state captured
 * just before that operation began. Covers both entry points the feature describes as "the most
 * recent pull/merge":
 *
 * - **A conflicted pull or branch switch still `AWAITING_CONFLICT`** — the user abandons resolution
 *   instead of completing it. Undoes the SAME operation, transitioning it to `ABORTED`.
 * - **A clean pull or branch switch that already `SUCCEEDED`**, with no operation currently active
 *   for the project — the pre-operation snapshot every pull/switch records (clean or conflicted) is
 *   still retained, so it can still be undone. The operation itself stays `SUCCEEDED` (already
 *   terminal). The undo is an `UNDO_PULL` operation of its own from before the first file changes until
 *   everything has arrived in the project, which stays locked as long.
 *
 * Neither may cost anybody work done since. A succeeded operation is undone only while the project is
 * exactly as the operation left it: every pending edit of an open document is landed first (or the undo
 * is refused, since what cannot be seen cannot be ruled out), and the runner then compares the branch,
 * the commit and all content, refusing with {@link ChangedSinceOperationError} on any difference. There
 * is deliberately no way to override that: the work at stake may be a colleague's, and everything the
 * operation brought in can be taken back with ordinary edits and commits instead. Abandoning a conflict
 * always works, because what was edited while it was open is carried over.
 *
 * Runs SYNC (over the internal git RPC), not through the worker's poll/claim queue — the same
 * seam `CompleteMergeUseCase` uses. Once files have been touched there is no failing any more: when
 * something goes wrong the `UNDO_PULL` operation stays `RUNNING`, and the git worker picks it up and
 * finishes it ({@link UndoPullUseCase.resume}). The pre-operation snapshot is only cleared once every
 * step before it has succeeded, so it is there for that.
 */
export class UndoPullUseCase {
  /**
   * @param projectMemberRepo - Resolves the actor's role for the authorization check.
   * @param auditLogRepo - Records the authorization denial and the successful undo.
   * @param gitRepositoryRepo - Loads the project's repository link and writes it back once undone.
   * @param gitOperationRepo - Locates the awaiting/most-recent pull operation and drives its transitions.
   * @param commandRunner - Restores the working tree to the pull's pre-operation snapshot.
   * @param conflictStageStore - Reads whether a snapshot is still retained, and clears it once undone.
   * @param reconciler - Reverts the restored change-set into the project's docs/live editors.
   * @param writebackFlusher - Lands the open documents' pending edits, so they are seen as work done since.
   * @param logger - Optional sink for best-effort audit-write failures.
   */
  constructor(
    private readonly projectMemberRepo: ProjectMemberRepository,
    private readonly auditLogRepo: AuditLogRepository,
    private readonly gitRepositoryRepo: GitRepositoryRepository,
    private readonly gitOperationRepo: GitOperationRepository,
    private readonly commandRunner: GitReadPort & GitMutationPort,
    private readonly conflictStageStore: ConflictStageStore,
    private readonly reconciler: FileChangeReconciler,
    private readonly writebackFlusher: CollaborativeWritebackFlusher,
    private readonly logger?: Logger,
  ) {}

  /**
   * Undoes `input.projectId`'s most recent conflicted pull/switch, or most recent cleanly-succeeded
   * pull.
   *
   * @param input - The acting user and the project.
   * @returns The undone operation's id and the commit the tree was restored to on success; a typed
   *   refusal otherwise —
   *   `InsufficientRoleError` when the actor is not at least an EDITOR,
   *   {@link RepositoryNotConnectedError} when the project has no connected repository,
   *   {@link NothingToUndoError} when no pull/switch is `AWAITING_CONFLICT` and no prior pull's
   *   pre-operation snapshot is still retained,
   *   `GitOperationInProgressError` when another operation is active and is not the
   *   `AWAITING_CONFLICT` pull/switch this undoes, {@link ChangedSinceOperationError} when work done since
   *   would be lost or the named operation is no longer the latest, {@link ChangesNotSettledError} when
   *   pending edits could not be landed first, or a {@link GitCommandFailedError} when restoring
   *   the snapshot fails. A {@link LandingUnfinishedError} means that git is back at the state before and
   *   that the rest follows without anybody doing anything.
   */
  async execute(input: UndoPullInput): Promise<Result<UndoPullResult, DomainError>> {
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

    const activeOperation = await this.gitOperationRepo.findActiveOperation(input.projectId);
    if (
      activeOperation &&
      activeOperation.state === 'AWAITING_CONFLICT' &&
      UNDOABLE_AWAITING_CONFLICT_KINDS.includes(activeOperation.kind)
    ) {
      if (meansAnotherOperation(input, activeOperation.id)) {
        return { success: false, error: ChangedSinceOperationError.because('newer_operation') };
      }
      return this.undoAwaitingConflict(input, activeOperation.id, activeOperation.kind);
    }

    // No AWAITING_CONFLICT pull/switch to undo directly: acquire the single-flight guard so this
    // cannot race a new operation, then look for the most recent clean content op (pull or switch)
    // that still has a snapshot. If another operation IS active (any kind/state other than the case
    // above), `withGuard` itself refuses with `GitOperationInProgressError` — the correct outcome,
    // since something else really is in progress.
    const guarded = await this.gitOperationRepo.withGuard(
      input.projectId,
      () => this.undoMostRecentSucceededContentOp(input),
      { purpose: 'UNDO_PULL' },
    );
    return guarded.success ? guarded.value : guarded;
  }

  /**
   * Case A: undoes the pull or branch switch currently `AWAITING_CONFLICT`, transitioning it to
   * `ABORTED`. `restoreToSnapshot` is itself kind-aware — a pull resets its branch to the snapshot's
   * `preOpHead` in place, while a switch checks the source branch back out without moving the target
   * branch's ref — and reports the branch `HEAD` ends on. This case walks the link's `currentBranch`
   * back to that reported branch (a no-op for a pull, the source branch for a switch) BEFORE
   * `refreshRowAfterUndo`, so the behind/ahead recompute runs against the corrected branch.
   */
  private async undoAwaitingConflict(
    input: UndoPullInput,
    operationId: GitOperationId,
    kind: GitOperationKind,
  ): Promise<Result<UndoPullResult, DomainError>> {
    const gitRepository = await this.gitRepositoryRepo.findByProjectId(input.projectId);
    if (gitRepository === null) {
      return { success: false, error: new RepositoryNotConnectedError() };
    }

    const transitioned = await this.gitOperationRepo.transition(operationId, 'RUNNING');
    if (!transitioned.success) return transitioned;

    // The runner carries over whatever was edited while the conflict was open. Pending edits are landed
    // first so it sees them; one that can not be is not lost either way — the document still holds it and
    // writes it later, into the restored tree — so a failed flush does not keep the user in the conflict.
    const flushed = await this.writebackFlusher.flushPendingWritebacks(input.projectId, { forRunningGitAction: true });
    if (!flushed.success) {
      this.logger?.warn('could not land pending edits before abandoning a conflict', {
        projectId: input.projectId.value,
        error: flushed.error,
      });
    }
    const restored = await this.commandRunner.restoreToSnapshot(input.projectId, { operationId, landed: false });
    if (!restored.success) {
      await this.gitOperationRepo.transition(operationId, 'AWAITING_CONFLICT');
      return restored;
    }

    const reverted = await landCompletely(input.projectId, this.logger, () =>
      this.reconciler.apply(input.projectId, restored.value.changes, 'undo', { resumed: true }),
    );
    if (!reverted.success) {
      // Abandoning again reports the same changes, so it can be repeated from here.
      await this.gitOperationRepo.transition(operationId, 'AWAITING_CONFLICT');
      return { success: false, error: new GitCommandFailedError('The files could not be restored everywhere. Try again.') };
    }

    // Undoing a conflicted BRANCH_SWITCH returns `HEAD` to the SOURCE branch (the restore checked it
    // back out), so the link's `currentBranch` must follow — otherwise it would keep pointing at the
    // target branch the switch was advanced to. Done BEFORE `refreshRowAfterUndo` so its behind/ahead
    // recompute runs against the corrected branch. For a pull abort the restored branch equals the
    // existing `currentBranch`, so this is a no-op.
    const restoredRepository = this.withCurrentBranch(gitRepository, restored.value.branch);
    await this.refreshRowAfterUndo(restoredRepository, input.projectId);
    await this.gitOperationRepo.clearConflicts(operationId);
    await this.conflictStageStore.clear(operationId);
    await this.gitOperationRepo.transition(operationId, 'ABORTED');

    await this.audit(input, operationId, 'awaiting_conflict', kind, reverted.value.anomalies);

    return { success: true, value: { operationId, headCommit: restored.value.headCommit } };
  }

  /**
   * Case B: no operation is currently active for the project. SCANS the project's recent undoable
   * content operations — `PULL`/`BRANCH_SWITCH` ({@link UNDOABLE_AWAITING_CONFLICT_KINDS}, excluding
   * `IMPORT`), newest-first over a bounded {@link UNDO_LOOKBACK} — and restores to the NEWEST that
   * `SUCCEEDED` AND still has a retained snapshot. Scanning past non-`SUCCEEDED` ops is load-bearing:
   * a later FAILED pull/switch must NOT hide an earlier valid undo point, and inspecting only the
   * single most-recent op (as this once did) let exactly that happen. This is the SAME selection the
   * undo-ref sweeper's keep-scan makes, so undo reaches exactly the undo point the sweeper preserves.
   * A snapshot READ FAILURE on a `SUCCEEDED` candidate is SURFACED (not swallowed as "absent"), so an
   * unreadable blob store is reported rather than silently downgraded to "nothing to undo".
   *
   * The chosen operation itself is left exactly as it was (already terminal). Like Case A, `restoreToSnapshot` reports the branch `HEAD` ends on, and this walks the
   * link's `currentBranch` back to it (a no-op for a pull, the source branch for a clean switch)
   * BEFORE `refreshRowAfterUndo`, so the behind/ahead recompute runs against the corrected branch.
   */
  private async undoMostRecentSucceededContentOp(input: UndoPullInput): Promise<Result<UndoPullResult, DomainError>> {
    const gitRepository = await this.gitRepositoryRepo.findByProjectId(input.projectId);
    if (gitRepository === null) {
      return { success: false, error: new RepositoryNotConnectedError() };
    }

    const undoable = await this.findUndoable(input.projectId);
    if (!undoable.success) return undoable;
    if (undoable.value === null) {
      return { success: false, error: new NothingToUndoError() };
    }
    const { operation } = undoable.value;
    if (meansAnotherOperation(input, operation.id)) {
      return { success: false, error: ChangedSinceOperationError.because('newer_operation') };
    }

    // Begun before looking at what the project holds: from here on nobody else writes to it, so what is
    // found to be unchanged stays so.
    const { id: undoId } = await this.gitOperationRepo.begin({
      projectId: input.projectId,
      kind: 'UNDO_PULL',
      triggeredByUserId: input.actorId,
    });
    const flushed = await this.writebackFlusher.flushPendingWritebacks(input.projectId, { forRunningGitAction: true });
    if (!flushed.success) {
      await this.gitOperationRepo.transition(undoId, 'ABORTED', { errorCode: 'ChangesNotSettledError' });
      return { success: false, error: new ChangesNotSettledError() };
    }
    const undone = await this.takeBack(input, operation, gitRepository, {});
    if (!undone.success) {
      if (undone.error instanceof LandingUnfinishedError) return undone;
      // Refused or failed before anything was touched.
      await (undone.error instanceof ChangedSinceOperationError
        ? this.gitOperationRepo.transition(undoId, 'ABORTED', { errorCode: undone.error.name })
        : this.gitOperationRepo.transition(undoId, 'FAILED', { errorCode: undone.error.name }));
      return undone;
    }
    const { anomalies, ...result } = undone.value;
    const driftSummary = buildGitDriftSummary(anomalies);
    await this.gitOperationRepo.transition(undoId, 'SUCCEEDED', driftSummary ? { driftSummary } : undefined);
    // Last, because until the undo is over its snapshot is what tells how to finish it.
    await this.conflictStageStore.clear(operation.id);
    return { success: true, value: result };
  }

  /**
   * Finishes an undo of a completed operation that was cut short.
   *
   * @param input - The `UNDO_PULL` operation to pick up.
   * @returns What was undone; a {@link LandingUnfinishedError} when the project is still half changed, or
   *   a {@link GitCommandFailedError} when the undo had not begun.
   */
  async resume(
    input: ResumeOperationInput,
  ): Promise<Result<UndoPullResult & { readonly anomalies: readonly GitReconcileAnomaly[] }, DomainError>> {
    const gitRepository = await this.gitRepositoryRepo.findByProjectId(input.projectId);
    if (gitRepository === null) return { success: false, error: new RepositoryNotConnectedError() };
    const undoable = await this.findUndoable(input.projectId);
    if (!undoable.success) return { success: false, error: new LandingUnfinishedError() };
    if (undoable.value === null || undoable.value.snapshot.undoing !== true) {
      return { success: false, error: new GitCommandFailedError('The undo was interrupted, and nothing was undone.') };
    }
    const { operation } = undoable.value;
    const undone = await this.takeBack(input, operation, gitRepository, {
      resumed: true,
      settleForLess: input.settleForLess,
    });
    if (undone.success) await this.conflictStageStore.clear(operation.id);
    return undone;
  }

  /**
   * The newest pull or switch that succeeded and still has a retained snapshot. Others are scanned past
   * (a failed one is no undo point), matching the sweeper's keep-selection exactly. A read failure
   * surfaces immediately; a confirmed-absent snapshot (already cleared) skips to the next older one.
   */
  private async findUndoable(
    projectId: ProjectId,
  ): Promise<Result<{ operation: GitOperation; snapshot: ConflictUndoSnapshot } | null, DomainError>> {
    const recentOperations = await this.gitOperationRepo.findRecentByKinds(
      projectId,
      UNDOABLE_AWAITING_CONFLICT_KINDS,
      UNDO_LOOKBACK,
    );
    for (const operation of recentOperations) {
      if (operation.state !== 'SUCCEEDED') continue;
      const snapshot = await this.conflictStageStore.readSnapshot(operation.id);
      if (!snapshot.success) return snapshot;
      if (snapshot.value !== null) return { success: true, value: { operation, snapshot: snapshot.value } };
    }
    return { success: true, value: null };
  }

  /** Restores the state before `operation` in git, then everywhere else. Safe to run again at any point. */
  private async takeBack(
    input: { readonly actorId: UserId; readonly projectId: ProjectId; readonly context?: RequestContext },
    operation: GitOperation,
    gitRepository: GitRepository,
    options: LandingOptions,
  ): Promise<Result<UndoPullResult & { readonly anomalies: readonly GitReconcileAnomaly[] }, DomainError>> {
    const restored = await this.commandRunner.restoreToSnapshot(input.projectId, {
      operationId: operation.id,
      landed: true,
    });
    if (!restored.success) return restored;

    const reverted = await landCompletely(input.projectId, this.logger, async () => {
      const applied = await this.reconciler.apply(input.projectId, restored.value.changes, 'undo', options);
      if (!applied.success) return applied;
      // Undoing a cleanly-succeeded BRANCH_SWITCH returns `HEAD` to the SOURCE branch (the restore
      // checked it back out), so the link's `currentBranch` must follow — otherwise it would keep
      // pointing at the target branch the switch advanced to. For a clean pull the restored branch
      // equals the existing `currentBranch`, so this is a no-op. Done BEFORE `refreshRowAfterUndo` so
      // its behind/ahead recompute runs against the corrected branch, mirroring Case A.
      const restoredRepository = this.withCurrentBranch(gitRepository, restored.value.branch);
      await this.refreshRowAfterUndo(restoredRepository, input.projectId);
      return applied;
    });
    if (!reverted.success) return reverted;

    const { anomalies } = reverted.value;
    await this.audit(input, operation.id, 'succeeded_pull', operation.kind, anomalies);
    return { success: true, value: { operationId: operation.id, headCommit: restored.value.headCommit, anomalies } };
  }

  private async audit(
    input: { readonly actorId: UserId; readonly projectId: ProjectId; readonly context?: RequestContext },
    operationId: GitOperationId,
    undoCase: string,
    kind: GitOperationKind,
    anomalies: readonly GitReconcileAnomaly[],
  ): Promise<void> {
    await recordAuditSuccess(
      this.auditLogRepo,
      {
        actorId: input.actorId,
        projectId: input.projectId,
        action: AUDIT_GIT_PULL_UNDONE,
        resourceType: 'GitOperation',
        resourceId: operationId.value,
        // `undoCase` alone can't tell a reverted pull from a reverted switch (both cases undo either
        // kind — see UNDOABLE_AWAITING_CONFLICT_KINDS above), and this action is shared by both rather
        // than split per-kind, so the undone operation's own `kind` rides along in the metadata to keep
        // the trail accurate. Fold any reconciler drift in too: reverting content onto a folder-occupied
        // path drops it too, and the user (no log access) must be able to see which paths.
        metadata: { case: undoCase, kind, ...anomalyAuditMetadata(anomalies) },
        context: input.context,
      },
      this.logger,
    );
  }

  /**
   * Rebuilds the loaded repository link with `currentBranch` set to `branch`, carrying every other
   * field over unchanged — the immutable-entity move `switch-branch.ts` makes when it advances the
   * current branch, applied here in reverse to walk it back to a switch's restored source branch.
   * Nothing is saved here; the returned row is handed to {@link refreshRowAfterUndo}, which persists
   * it (and recomputes behind/ahead against the corrected `currentBranch`).
   */
  private withCurrentBranch(loaded: GitRepository, branch: string): GitRepository {
    return new GitRepository(
      loaded.id,
      loaded.projectId,
      loaded.provider,
      loaded.remoteUrl,
      loaded.credentialReference,
      branch,
      loaded.syncStatus,
      loaded.defaultBranch,
      loaded.lastKnownRemoteHead,
      loaded.lastSyncAt,
      loaded.createdAt,
      loaded.connectedByUserId,
    );
  }

  /**
   * Recomputes the repository link's sync status against the already-fetched remote-tracking ref
   * (the reset touches only the local branch, never the tracking ref) and rewrites the loaded row
   * with it. Every other field is carried over unchanged. A recompute failure is swallowed and the
   * row's prior status is kept — a best-effort refresh, not itself part of the undo's correctness.
   */
  private async refreshRowAfterUndo(loaded: GitRepository, projectId: ProjectId): Promise<void> {
    const behindAhead = await this.commandRunner.getBehindAhead(projectId, loaded.currentBranch);
    const syncStatus: GitSyncStatus = behindAhead.success
      ? deriveSyncStatus(behindAhead.value.behind, behindAhead.value.ahead)
      : loaded.syncStatus;

    const updated = new GitRepository(
      loaded.id,
      loaded.projectId,
      loaded.provider,
      loaded.remoteUrl,
      loaded.credentialReference,
      loaded.currentBranch,
      syncStatus,
      loaded.defaultBranch,
      loaded.lastKnownRemoteHead,
      loaded.lastSyncAt,
      loaded.createdAt,
      loaded.connectedByUserId,
    );
    await this.gitRepositoryRepo.save(updated);
  }
}

/** Whether the request names an operation, and it is not the one an undo would take back now. */
function meansAnotherOperation(input: UndoPullInput, operationId: GitOperationId): boolean {
  return input.operationId !== undefined && !input.operationId.equals(operationId);
}
