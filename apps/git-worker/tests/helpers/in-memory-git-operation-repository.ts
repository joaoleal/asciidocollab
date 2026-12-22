import { randomUUID } from 'crypto';
import {
  GitOperation,
  GitConflict,
  GitOperationId,
  GitConflictId,
  GitOperationInProgressError,
  IllegalGitOperationTransitionError,
  GitConflictNotFoundError,
  GIT_OPERATION_LEGAL_TRANSITIONS,
  TERMINAL_GIT_OPERATION_STATES,
} from '@asciidocollab/domain';
import type {
  ConflictResolution,
  CreateGitConflictInput,
  EnqueueGitOperationInput,
  GitGuardOptions,
  GitGuardPurpose,
  GitOperationKind,
  GitOperationRepository,
  GitOperationTransitionInput,
  GitOperationTransitionTarget,
  ProjectId,
  Result,
} from '@asciidocollab/domain';

/**
 * A local, minimal in-memory `GitOperationRepository` fake for this app's run-loop tests.
 *
 * Not a re-export of `packages/domain/tests/ports/git/in-memory-git-operation-repository.ts`:
 * that file imports domain's value objects/entities from its own package's `src/` (nominally
 * typed via private/protected fields), which is a different module instance than the compiled
 * `@asciidocollab/domain` (`dist/`) this app itself imports — TypeScript treats the two as
 * incompatible types across that boundary. So this app keeps its own small fake, built only
 * against the public `@asciidocollab/domain` package, mirroring the domain fake's semantics
 * (FIFO claim, opportunistic stale-heartbeat reclaim, `transition` validated against the same
 * `GIT_OPERATION_LEGAL_TRANSITIONS` table) closely enough to exercise the run loop faithfully.
 */
export class InMemoryGitOperationRepository implements GitOperationRepository {
  private readonly operations = new Map<string, GitOperation>();
  private readonly insertionOrder = new Map<string, number>();
  private readonly conflicts = new Map<string, GitConflict>();
  /** Projects a synchronous `withGuard` action is running for right now, with what it is held for. */
  private readonly guardedProjects = new Map<string, GitGuardPurpose>();
  private nextSequence = 0;

  /**
   * Enqueues a new operation in the QUEUED state, oldest-first for later FIFO claiming. Mirrors the
   * real adapter's `GitOperation_one_active_per_project` partial-unique invariant: a project that
   * already has an active (QUEUED/RUNNING/AWAITING_CONFLICT) operation rejects a second enqueue
   * with {@link GitOperationInProgressError}, exactly as the Prisma adapter maps the Postgres
   * P2002 unique-constraint violation (and as the domain package's own in-memory fake does).
   */
  async enqueue(input: EnqueueGitOperationInput): Promise<GitOperation> {
    const alreadyActive = [...this.operations.values()].some(
      (op) => op.projectId.value === input.projectId.value && op.isActive,
    );
    if (alreadyActive) {
      throw new GitOperationInProgressError();
    }
    await input.beforeQueued?.();
    const operation = new GitOperation(
      GitOperationId.create(randomUUID()),
      input.projectId,
      input.kind,
      'QUEUED',
      input.triggeredByUserId,
      input.branch ?? null,
      0,
      null,
      null,
      null,
      null,
      new Date(),
      null,
      null,
      [...(input.expectedCommits ?? [])],
    );
    this.store(operation);
    return operation;
  }

  /** Records an operation that is running from the start. */
  async begin(input: EnqueueGitOperationInput): Promise<GitOperation> {
    const active = await this.findActiveOperation(input.projectId);
    if (active !== null) throw new GitOperationInProgressError();
    const now = new Date();
    const operation = new GitOperation(
      GitOperationId.create(randomUUID()),
      input.projectId,
      input.kind,
      'RUNNING',
      input.triggeredByUserId,
      input.branch ?? null,
      0,
      now,
      null,
      now,
      null,
      now,
      null,
      randomUUID(),
    );
    this.store(operation);
    return operation;
  }

  async claimNextQueued(staleHeartbeatAfterMs: number): Promise<GitOperation | null> {
    const now = new Date();

    const queued = this.oldestFirst((op) => op.state === 'QUEUED');
    if (queued) return this.claim(queued, now);

    const staleRunning = this.oldestFirst(
      (op) => op.state === 'RUNNING' && this.isStale(op, now, staleHeartbeatAfterMs),
    );
    if (staleRunning) return this.claim(staleRunning, now);

    return null;
  }

  async heartbeat(operationId: GitOperationId, claimId?: string): Promise<boolean> {
    const operation = this.operations.get(operationId.value);
    if (operation?.state !== 'RUNNING' || (claimId !== undefined && operation.claimId !== claimId)) return false;

    this.store(
      new GitOperation(
        operation.id,
        operation.projectId,
        operation.kind,
        operation.state,
        operation.triggeredByUserId,
        operation.branch,
        operation.progress,
        new Date(),
        operation.errorCode,
        operation.startedAt,
        operation.finishedAt,
        operation.createdAt,
        operation.driftSummary,
        operation.claimId,
        operation.expectedCommits,
      ),
    );
    return true;
  }

  async transition(
    operationId: GitOperationId,
    toState: GitOperationTransitionTarget,
    input: GitOperationTransitionInput = {},
  ): Promise<Result<GitOperation, IllegalGitOperationTransitionError>> {
    const operation = this.operations.get(operationId.value);
    const fromState = operation?.state ?? null;

    if (!operation || !(GIT_OPERATION_LEGAL_TRANSITIONS[operation.state] as readonly string[]).includes(toState) || (input.claimId !== undefined && operation.claimId !== input.claimId)) {
      return { success: false, error: new IllegalGitOperationTransitionError(fromState, toState) };
    }

    const isTerminal = TERMINAL_GIT_OPERATION_STATES.includes(toState);
    const now = new Date();
    const transitioned = new GitOperation(
      operation.id,
      operation.projectId,
      operation.kind,
      toState,
      operation.triggeredByUserId,
      operation.branch,
      isTerminal ? 100 : operation.progress,
      toState === 'RUNNING' ? now : operation.heartbeatAt,
      toState === 'FAILED' || toState === 'ABORTED' ? (input.errorCode ?? null) : null,
      toState === 'RUNNING' ? now : operation.startedAt,
      isTerminal ? now : operation.finishedAt,
      operation.createdAt,
      toState === 'SUCCEEDED' ? (input.driftSummary ?? null) : null,
      toState === 'RUNNING' ? randomUUID() : operation.claimId,
      operation.expectedCommits,
    );
    this.store(transitioned);
    return { success: true, value: transitioned };
  }

  async withGuard<T>(
    projectId: ProjectId,
    action: () => Promise<T>,
    options: GitGuardOptions,
  ): Promise<Result<T, GitOperationInProgressError>> {
    const { excludeOperationId, purpose } = options;
    const busy = [...this.operations.values()].some(
      (op) =>
        op.projectId.value === projectId.value &&
        op.isActive &&
        op.id.value !== excludeOperationId?.value,
    );
    if (busy) {
      return { success: false, error: new GitOperationInProgressError() };
    }
    if (excludeOperationId !== undefined) return { success: true, value: await action() };
    this.guardedProjects.set(projectId.value, purpose);
    try {
      return { success: true, value: await action() };
    } finally {
      this.guardedProjects.delete(projectId.value);
    }
  }

  /** True while a synchronous guarded action for `purpose` runs for the project; this fake is the worker. */
  async isGuardedByWorkerFor(projectId: ProjectId, purpose: GitGuardPurpose): Promise<boolean> {
    return this.guardedProjects.get(projectId.value) === purpose;
  }

  async findById(operationId: GitOperationId): Promise<GitOperation | null> {
    return this.operations.get(operationId.value) ?? null;
  }

  async findActiveOperation(projectId: ProjectId): Promise<GitOperation | null> {
    return (
      [...this.operations.values()].find(
        (op) => op.projectId.value === projectId.value && op.isActive,
      ) ?? null
    );
  }

  async createConflict(input: CreateGitConflictInput): Promise<GitConflict> {
    const recorded = [...this.conflicts.values()].find(
      (other) => other.operationId.equals(input.operationId) && other.path === input.path,
    );
    const conflict = new GitConflict(
      recorded?.id ?? GitConflictId.create(randomUUID()),
      input.operationId,
      input.path,
      input.isBinary ?? false,
      false,
      null,
      new Date(),
    );
    this.conflicts.set(conflict.id.value, conflict);
    return conflict;
  }

  async listConflicts(operationId: GitOperationId): Promise<GitConflict[]> {
    return [...this.conflicts.values()].filter((conflict) => conflict.operationId.value === operationId.value);
  }

  async getConflict(conflictId: GitConflictId): Promise<GitConflict | null> {
    return this.conflicts.get(conflictId.value) ?? null;
  }

  async clearConflicts(operationId: GitOperationId): Promise<void> {
    for (const [id, conflict] of this.conflicts) {
      if (conflict.operationId.value === operationId.value) this.conflicts.delete(id);
    }
  }

  async resolveConflict(
    operationId: GitOperationId,
    path: string,
    resolution: ConflictResolution,
  ): Promise<Result<GitConflict, GitConflictNotFoundError>> {
    const existing = [...this.conflicts.values()].find(
      (conflict) => conflict.operationId.value === operationId.value && conflict.path === path,
    );
    if (!existing) {
      return { success: false, error: new GitConflictNotFoundError(path) };
    }

    const resolved = new GitConflict(
      existing.id,
      existing.operationId,
      existing.path,
      existing.isBinary,
      true,
      resolution,
      existing.createdAt,
    );
    this.conflicts.set(resolved.id.value, resolved);
    return { success: true, value: resolved };
  }

  async findMostRecentByKind(projectId: ProjectId, kind: GitOperationKind): Promise<GitOperation | null> {
    return (
      [...this.operations.values()]
        .filter((op) => op.projectId.value === projectId.value && op.kind === kind)
        .toSorted((a, b) => this.byNewestFirst(a, b))[0] ?? null
    );
  }

  async findMostRecentByKinds(
    projectId: ProjectId,
    kinds: readonly GitOperationKind[],
  ): Promise<GitOperation | null> {
    return (
      [...this.operations.values()]
        .filter((op) => op.projectId.value === projectId.value && kinds.includes(op.kind))
        .toSorted((a, b) => this.byNewestFirst(a, b))[0] ?? null
    );
  }

  async findRecentByKinds(
    projectId: ProjectId,
    kinds: readonly GitOperationKind[],
    limit: number,
  ): Promise<GitOperation[]> {
    return [...this.operations.values()]
      .filter((op) => op.projectId.value === projectId.value && kinds.includes(op.kind))
      .toSorted((a, b) => this.byNewestFirst(a, b))
      .slice(0, limit);
  }

  private oldestFirst(predicate: (op: GitOperation) => boolean): GitOperation | undefined {
    return [...this.operations.values()]
      .filter(predicate)
      .toSorted((a, b) => this.sequenceOf(a) - this.sequenceOf(b))[0];
  }

  private isStale(operation: GitOperation, now: Date, staleHeartbeatAfterMs: number): boolean {
    if (operation.heartbeatAt === null) return true;
    return now.getTime() - operation.heartbeatAt.getTime() >= staleHeartbeatAfterMs;
  }

  private claim(operation: GitOperation, now: Date): GitOperation {
    const claimed = new GitOperation(
      operation.id,
      operation.projectId,
      operation.kind,
      'RUNNING',
      operation.triggeredByUserId,
      operation.branch,
      operation.progress,
      now,
      operation.errorCode,
      operation.startedAt ?? now,
      operation.finishedAt,
      operation.createdAt,
      null,
      randomUUID(),
      operation.expectedCommits,
    );
    this.store(claimed);
    return claimed;
  }

  private store(operation: GitOperation): void {
    if (!this.insertionOrder.has(operation.id.value)) {
      this.insertionOrder.set(operation.id.value, this.nextSequence++);
    }
    this.operations.set(operation.id.value, operation);
  }

  private sequenceOf(operation: GitOperation): number {
    return this.insertionOrder.get(operation.id.value) ?? Number.MAX_SAFE_INTEGER;
  }

  /**
   * Orders two operations newest-first for the "most recent"/"recent" reads, matching the Prisma
   * adapter's `createdAt desc, id desc` EXACTLY: `createdAt` decides, and a same-timestamp tie falls
   * back to `id` descending — not insertion order — so a fake and the real adapter reading the same
   * rows always agree on which one wins a tie. `id` is a UUID string; a plain `>`/`<` comparison over
   * it is a stable, deterministic total order, matching the adapter's `id desc` secondary sort.
   */
  private byNewestFirst(a: GitOperation, b: GitOperation): number {
    const byCreatedAt = b.createdAt.getTime() - a.createdAt.getTime();
    if (byCreatedAt !== 0) return byCreatedAt;
    if (a.id.value === b.id.value) return 0;
    return a.id.value > b.id.value ? -1 : 1;
  }
}
