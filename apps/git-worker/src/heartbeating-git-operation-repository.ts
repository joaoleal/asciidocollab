import type {
  ConflictResolution,
  CreateGitConflictInput,
  EnqueueGitOperationInput,
  GitConflict,
  GitConflictId,
  GitConflictNotFoundError,
  GitOperation,
  GitOperationId,
  GitOperationInProgressError,
  GitOperationKind,
  GitOperationRepository,
  GitOperationTransitionInput,
  GitOperationTransitionTarget,
  IllegalGitOperationTransitionError,
  ProjectId,
  Result,
} from '@asciidocollab/domain';

/**
 * A {@link GitOperationRepository} decorator that keeps an operation's heartbeat fresh for as long as
 * a SYNCHRONOUS use case holds it `RUNNING`.
 *
 * Completing or aborting a conflict runs over the internal RPC, not through the run loop: the use case
 * moves the project's `AWAITING_CONFLICT` operation back to `RUNNING` itself and then does the git work
 * in-line. Nothing refreshed that row's heartbeat meanwhile, so a resolve slower than the stale
 * threshold looked exactly like a crashed worker — `claimNextQueued` reclaimed the row, and the run
 * loop's recovery aborted the very merge the live resolve was in the middle of. Wrapping the use
 * case's repository in this decorator heartbeats every operation it moves into `RUNNING`, on the same
 * interval the run loop uses, until the operation leaves `RUNNING` through this same repository.
 *
 * One instance per call: {@link stopAll} MUST run when the call ends (in a `finally`), so an
 * operation left `RUNNING` by a use case that threw does not keep a heartbeat forever — that would
 * make a genuinely abandoned operation unreclaimable. Every other method delegates unchanged.
 */
export class HeartbeatingGitOperationRepository implements GitOperationRepository {
  private readonly timers = new Map<string, ReturnType<typeof setInterval>>();

  /**
   * @param inner - The repository every call is delegated to.
   * @param heartbeatIntervalMs - How often a held operation's heartbeat is refreshed; the run loop's
   *   own interval, which is well inside the stale-reclaim threshold.
   * @param onHeartbeatError - Receives a failed refresh; the refresh is best-effort and retried on the
   *   next tick.
   */
  constructor(
    private readonly inner: GitOperationRepository,
    private readonly heartbeatIntervalMs: number,
    private readonly onHeartbeatError: (error: unknown, operationId: GitOperationId) => void = () => undefined,
  ) {}

  /** Stops every heartbeat this instance started. Idempotent. */
  stopAll(): void {
    for (const timer of this.timers.values()) clearInterval(timer);
    this.timers.clear();
  }

  /**
   * Transitions the operation, then starts heartbeating it when it entered `RUNNING` and stops when
   * it left it.
   *
   * @param operationId - Forwarded unchanged; see the port.
   * @param toState - Forwarded unchanged; see the port.
   * @param input - Forwarded unchanged; see the port.
   * @returns The updated operation, or the illegal-transition refusal (which changes no heartbeat).
   */
  async transition(
    operationId: GitOperationId,
    toState: GitOperationTransitionTarget,
    input?: GitOperationTransitionInput,
  ): Promise<Result<GitOperation, IllegalGitOperationTransitionError>> {
    const result = await this.inner.transition(operationId, toState, input);
    if (!result.success) return result;
    this.stop(operationId);
    if (toState === 'RUNNING') {
      const timer = setInterval(() => {
        this.inner.heartbeat(operationId).catch((error: unknown) => this.onHeartbeatError(error, operationId));
      }, this.heartbeatIntervalMs);
      this.timers.set(operationId.value, timer);
    }
    return result;
  }

  private stop(operationId: GitOperationId): void {
    const timer = this.timers.get(operationId.value);
    if (timer === undefined) return;
    clearInterval(timer);
    this.timers.delete(operationId.value);
  }

  /**
   * @param input - Forwarded unchanged; see the port.
   * @returns The persisted operation.
   */
  enqueue(input: EnqueueGitOperationInput): Promise<GitOperation> {
    return this.inner.enqueue(input);
  }

  /**
   * @param projectId - Forwarded unchanged; see the port.
   * @param action - Forwarded unchanged; see the port.
   * @param excludeOperationId - Forwarded unchanged; see the port.
   * @returns `action`'s result, or the in-progress refusal.
   */
  withGuard<T>(
    projectId: ProjectId,
    action: () => Promise<T>,
    excludeOperationId?: GitOperationId,
  ): Promise<Result<T, GitOperationInProgressError>> {
    return this.inner.withGuard(projectId, action, excludeOperationId);
  }

  /**
   * @param staleHeartbeatAfterMs - Forwarded unchanged; see the port.
   * @returns The claimed operation, or null.
   */
  claimNextQueued(staleHeartbeatAfterMs: number): Promise<GitOperation | null> {
    return this.inner.claimNextQueued(staleHeartbeatAfterMs);
  }

  /**
   * @param operationId - Forwarded unchanged; see the port.
   * @returns Resolves once refreshed.
   */
  heartbeat(operationId: GitOperationId): Promise<void> {
    return this.inner.heartbeat(operationId);
  }

  /**
   * @param projectId - Forwarded unchanged; see the port.
   * @returns The project's active operation, or null.
   */
  findActiveOperation(projectId: ProjectId): Promise<GitOperation | null> {
    return this.inner.findActiveOperation(projectId);
  }

  /**
   * @param operationId - Forwarded unchanged; see the port.
   * @returns The operation, or null.
   */
  findById(operationId: GitOperationId): Promise<GitOperation | null> {
    return this.inner.findById(operationId);
  }

  /**
   * @param projectId - Forwarded unchanged; see the port.
   * @param kind - Forwarded unchanged; see the port.
   * @returns The most recent operation of that kind, or null.
   */
  findMostRecentByKind(projectId: ProjectId, kind: GitOperationKind): Promise<GitOperation | null> {
    return this.inner.findMostRecentByKind(projectId, kind);
  }

  /**
   * @param projectId - Forwarded unchanged; see the port.
   * @param kinds - Forwarded unchanged; see the port.
   * @returns The most recent operation of any of those kinds, or null.
   */
  findMostRecentByKinds(projectId: ProjectId, kinds: readonly GitOperationKind[]): Promise<GitOperation | null> {
    return this.inner.findMostRecentByKinds(projectId, kinds);
  }

  /**
   * @param projectId - Forwarded unchanged; see the port.
   * @param kinds - Forwarded unchanged; see the port.
   * @param limit - Forwarded unchanged; see the port.
   * @returns The most recent operations of those kinds, newest first.
   */
  findRecentByKinds(projectId: ProjectId, kinds: readonly GitOperationKind[], limit: number): Promise<GitOperation[]> {
    return this.inner.findRecentByKinds(projectId, kinds, limit);
  }

  /**
   * @param input - Forwarded unchanged; see the port.
   * @returns The created conflict.
   */
  createConflict(input: CreateGitConflictInput): Promise<GitConflict> {
    return this.inner.createConflict(input);
  }

  /**
   * @param operationId - Forwarded unchanged; see the port.
   * @returns The operation's conflicts.
   */
  listConflicts(operationId: GitOperationId): Promise<GitConflict[]> {
    return this.inner.listConflicts(operationId);
  }

  /**
   * @param conflictId - Forwarded unchanged; see the port.
   * @returns The conflict, or null.
   */
  getConflict(conflictId: GitConflictId): Promise<GitConflict | null> {
    return this.inner.getConflict(conflictId);
  }

  /**
   * @param operationId - Forwarded unchanged; see the port.
   * @returns Resolves once cleared.
   */
  clearConflicts(operationId: GitOperationId): Promise<void> {
    return this.inner.clearConflicts(operationId);
  }

  /**
   * @param operationId - Forwarded unchanged; see the port.
   * @param path - Forwarded unchanged; see the port.
   * @param resolution - Forwarded unchanged; see the port.
   * @returns The updated conflict, or the not-found refusal.
   */
  resolveConflict(
    operationId: GitOperationId,
    path: string,
    resolution: ConflictResolution,
  ): Promise<Result<GitConflict, GitConflictNotFoundError>> {
    return this.inner.resolveConflict(operationId, path, resolution);
  }
}
