import { UserId } from '../../value-objects/ids/user-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import { isCommitHash } from '../../value-objects/git/commit-hash';
import { GitMutationPort, GitReadPort } from '../../ports/git/git-command-runner';
import { GitOperationRepository } from '../../ports/git/git-operation-repository';
import { ConflictStageStore } from '../../ports/git/conflict-stage-store';
import { GitRepositoryRepository } from '../../ports/project/git-repository.repository';
import { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import { CollaborativeWritebackFlusher } from '../../ports/storage/collaborative-writeback-flusher';
import { Logger } from '../../ports/observability/logger';
import { DomainError } from '../../errors/domain-error';
import { RepositoryNotConnectedError } from '../../errors/git/repository-not-connected';
import { ChangesOutdatedError } from '../../errors/git/changes-outdated';
import { GitCommandFailedError } from '../../errors/git/git-command-failed';
import { LandingUnfinishedError } from '../../errors/git/landing-unfinished';
import { ValidationError } from '../../errors/common/validation-error';
import { requireGitRole } from './git-role-guard';
import { DiscardPlan, pathsToRestore, readDiscardPlan } from './discard-plan';
import { FileChangeReconciler, ResumeOperationInput } from './pull-changes';
import { landCompletely } from './land-completely';
import { buildGitDriftSummary } from '../../types/git-drift-summary';
import { GitChangeReconcileResult, GitReconcileAnomaly, anomalyAuditMetadata } from './git-change-reconciler';
import { Result } from '../../types/result';
import { RequestContext } from '../../types/request-context';
import { recordAuditSuccess } from '../audit-recording';
import { AUDIT_GIT_CHANGES_DISCARDED } from '../../audit-actions';

/** Everything `DiscardChangesUseCase.execute` needs to restore one or more files. */
export interface DiscardChangesInput {
  /** The user asking to discard/restore. Must be at least an EDITOR on the project. */
  readonly actorId: UserId;
  /** The project whose working tree to restore. */
  readonly projectId: ProjectId;
  /**
   * Project-relative paths (no leading slash) of the changes to discard, each one the user was shown
   * in the preview. A renamed file is named by its NEW path; the path it came from is restored along
   * with it. With `fromCommit`, exactly the one file to restore.
   */
  readonly paths: readonly string[];
  /**
   * The fingerprint `PreviewDiscardUseCase` returned with the list the user reviewed. There is no way
   * to discard without one.
   */
  readonly fingerprint: string;
  /** When given, restores each path to its content at this commit instead of dropping back to HEAD. */
  readonly fromCommit?: string;
  /** Request origin, captured into audit metadata for a denial. */
  readonly context?: RequestContext;
}

/** What a successful discard/restore hands back. */
export interface DiscardChangesResult {
  /** Workspace-relative paths (no leading slash) of every file this run restored. */
  readonly restoredPaths: readonly string[];
}

/**
 * Resolves the selected changes against the reviewed list, refusing a path that is not on it — a
 * file that is not a pending change must never be deleted or overwritten by a discard.
 */
function pathsForSelection(plan: DiscardPlan, selected: readonly string[]): Result<readonly string[], DomainError> {
  const byPath = new Map(plan.changes.map((change) => [change.path, change]));
  const paths = new Set<string>();
  for (const path of selected) {
    const change = byPath.get(path);
    if (change === undefined) return { success: false, error: new ChangesOutdatedError() };
    for (const restored of pathsToRestore(change)) paths.add(restored);
  }
  return { success: true, value: [...paths] };
}

/**
 * Discards a file's uncommitted working-tree changes, or restores it to a chosen commit — a
 * whole-project mutating git action (the authorization matrix lists discard under EDITOR): it
 * self-gates role and takes the project's single-flight guard.
 *
 * Unlike commit/pull, this deliberately does NOT capture or preserve any open document's live
 * text — the whole point of a discard is to throw that live text away.
 * What it does insist on is that the user knew: under the guard, the complete list of changes is read
 * again (the open documents' pending edits included) and compared with the fingerprint of the list
 * the user reviewed. Anything edited, added, deleted or committed since refuses the whole action with
 * a {@link ChangesOutdatedError} before a single file is touched.
 * The restored (committed)
 * content the runner produces is landed back into the project, INCLUDING into any currently open
 * collaborative editor, via the injected {@link FileChangeReconciler}: for a file whose document
 * has an open room, the reconciler routes the restored content through the collaborative source of
 * truth, overwriting the user's discarded live text with what was just restored. That is the
 * intended behavior, not a bug.
 *
 * From before the changes are read again the discard is a `DISCARD` operation of its own. It keeps the
 * project locked until everything has arrived, and should that fail, or the process die, the git worker
 * finishes it ({@link DiscardChangesUseCase.resume}).
 */
export class DiscardChangesUseCase {
  /**
   * @param projectMemberRepo - Resolves the actor's role for the authorization check.
   * @param auditLogRepo - Records the authorization denial.
   * @param gitRepositoryRepo - Confirms the project has a connected repository.
   * @param gitOperationRepo - Single-flight guard so this cannot race another git action.
   * @param commandRunner - Re-reads the changes at stake, then restores the given paths in the working
   *   tree and produces the change-set.
   * @param conflictStageStore - Holds what the runner recorded about a discard, until it is over.
   * @param reconciler - Lands the restored change-set into the project, including any open editor.
   * @param writebackFlusher - Lands the open documents' pending edits before the list is compared.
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
   * Restores `input.paths` in the project's working tree — to HEAD, or, with `input.fromCommit`, to
   * their content at that commit — and lands the result into the project.
   *
   * @param input - The acting user, the project, the paths to restore, the fingerprint of the list the
   *   user reviewed, and the optional commit to restore them from.
   * @returns The restored paths on success; a typed refusal otherwise —
   *   {@link InsufficientRoleError} when the actor is not at least an EDITOR,
   *   {@link RepositoryNotConnectedError} when the project has no connected repository, a
   *   {@link ChangesOutdatedError} when the changes are not the ones the user reviewed, a
   *   {@link ChangesNotSettledError} when that could not be established, a {@link ValidationError}
   *   when a restore does not name one file of the project that the given commit has, the {@link GitCommandFailedError} the underlying git command fails with, or a
   *   {@link GitOperationInProgressError} when another git action is already in flight for this
   *   project. A {@link LandingUnfinishedError} means that the files are restored and that the rest
   *   follows without anybody doing anything.
   */
  async execute(input: DiscardChangesInput): Promise<Result<DiscardChangesResult, DomainError>> {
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

    if (input.fromCommit !== undefined && (input.paths.length !== 1 || !isCommitHash(input.fromCommit))) {
      return { success: false, error: new ValidationError('A restore names one file and a commit hash.') };
    }

    const repository = await this.gitRepositoryRepo.findByProjectId(input.projectId);
    if (repository === null) {
      return { success: false, error: new RepositoryNotConnectedError() };
    }

    const guarded = await this.gitOperationRepo.withGuard(
      input.projectId,
      () => this.discardWhileGuarded(input),
      { purpose: 'DISCARD' },
    );
    // `withGuard` wraps the inner Result in its own Result (its failure is
    // `GitOperationInProgressError`, a peer of the inner step's own refusals) — unwrap so callers
    // see one flat Result regardless of which layer refused.
    return guarded.success ? guarded.value : guarded;
  }

  /**
   * Reads the changes again and checks they are still the reviewed ones; then every path to restore,
   * taken from that fresh reading rather than from the request, so nothing the user was not shown can
   * be named.
   */
  private async reviewedPaths(input: DiscardChangesInput): Promise<Result<readonly string[], DomainError>> {
    const [restoredPath] = input.paths;
    const restore =
      input.fromCommit === undefined || restoredPath === undefined
        ? undefined
        : { path: restoredPath, fromCommit: input.fromCommit };
    const plan = await readDiscardPlan(
      { commandRunner: this.commandRunner, writebackFlusher: this.writebackFlusher, holdsProject: true, logger: this.logger },
      input.projectId,
      { restore },
    );
    if (!plan.success) return plan;
    if (plan.value.fingerprint !== input.fingerprint) return { success: false, error: new ChangesOutdatedError() };
    if (restore !== undefined) return { success: true, value: [restore.path] };
    return pathsForSelection(plan.value, input.paths);
  }

  /**
   * Restores the given paths and lands the resulting change-set — the part of the flow held under
   * the project's single-flight guard.
   */
  private async discardWhileGuarded(
    input: DiscardChangesInput,
  ): Promise<Result<DiscardChangesResult, DomainError>> {
    // Begun before reading the changes again: from here on nobody else writes to the project, so what is
    // discarded is what is compared with the reviewed list.
    const { id: operationId } = await this.gitOperationRepo.begin({
      projectId: input.projectId,
      kind: 'DISCARD',
      triggeredByUserId: input.actorId,
    });
    const reviewed = await this.reviewedPaths(input);
    if (!reviewed.success) {
      await this.gitOperationRepo.transition(operationId, 'ABORTED', { errorCode: reviewed.error.name });
      return reviewed;
    }
    const changeSet = await this.commandRunner.discardChanges(input.projectId, {
      paths: reviewed.value,
      fromCommit: input.fromCommit,
      operationId,
    });
    if (!changeSet.success) {
      if (changeSet.error instanceof LandingUnfinishedError) return changeSet;
      await this.conflictStageStore.clear(operationId);
      await this.gitOperationRepo.transition(operationId, 'FAILED', { errorCode: changeSet.error.name });
      return changeSet;
    }

    const landed = await landCompletely(input.projectId, this.logger, () =>
      this.reconciler.apply(input.projectId, changeSet.value, 'discard'),
    );
    if (!landed.success) return landed;

    await this.conflictStageStore.clear(operationId);
    const driftSummary = buildGitDriftSummary(landed.value.anomalies);
    await this.gitOperationRepo.transition(operationId, 'SUCCEEDED', driftSummary ? { driftSummary } : undefined);
    await this.audit(input, landed.value);
    return { success: true, value: { restoredPaths: landed.value.changedPaths } };
  }

  /**
   * Finishes a discard that was cut short, or takes it back when somebody has edited one of its files
   * since: what they wrote was never shown to whoever confirmed the discard.
   *
   * @param input - The `DISCARD` operation to pick up.
   * @returns The finished discard; a {@link LandingUnfinishedError} when the project is still half
   *   changed, or a {@link GitCommandFailedError} when the discard did not take place.
   */
  async resume(
    input: ResumeOperationInput,
  ): Promise<Result<DiscardChangesResult & { readonly anomalies: readonly GitReconcileAnomaly[] }, DomainError>> {
    const interrupted = await this.commandRunner.finishInterrupted(input.projectId, input.operationId);
    if (!interrupted.success) return { success: false, error: new LandingUnfinishedError() };
    const pickedUp = interrupted.value;
    if (pickedUp !== null) {
      const landed = await landCompletely(input.projectId, this.logger, () =>
        this.reconciler.apply(input.projectId, pickedUp.changes, pickedUp.status === 'finished' ? 'discard' : 'undo', {
          resumed: true,
          settleForLess: input.settleForLess,
        }),
      );
      if (!landed.success) return landed;
      await this.conflictStageStore.clear(input.operationId);
      if (pickedUp.status === 'finished') {
        await this.audit(input, landed.value);
        return { success: true, value: { restoredPaths: landed.value.changedPaths, anomalies: landed.value.anomalies } };
      }
    }
    return { success: false, error: new GitCommandFailedError('The discard was interrupted, and nothing was discarded.') };
  }

  private async audit(
    input: { readonly actorId: UserId; readonly projectId: ProjectId; readonly context?: RequestContext },
    landed: GitChangeReconcileResult,
  ): Promise<void> {
    await recordAuditSuccess(
      this.auditLogRepo,
      {
        actorId: input.actorId,
        projectId: input.projectId,
        action: AUDIT_GIT_CHANGES_DISCARDED,
        resourceType: 'Project',
        resourceId: input.projectId.value,
        metadata: { count: landed.changedPaths.length, ...anomalyAuditMetadata(landed.anomalies) },
        context: input.context,
      },
      this.logger,
    );
  }
}
