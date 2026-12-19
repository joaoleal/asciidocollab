import type {
  ConflictResolution,
  CreateGitConflictInput,
  EnqueueGitOperationInput,
  GitConflict,
  GitConflictId,
  GitConflictNotFoundError,
  GitGuardOptions,
  GitGuardPurpose,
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
import { Claim, runUnderClaim, type ClaimOptions } from './claim.js';
import type { OperationsHeldHere } from './operations-held-here.js';

/** A held operation's claim and the timer that keeps it. */
interface HeldOperation {
  readonly claim: Claim;
  /** Replaced when the run loop of this same process claims the operation again. */
  claimId: string | null;
  readonly timer: ReturnType<typeof setInterval>;
  /** The refresh that is under way, if any; never rejects. */
  refreshing: Promise<void>;
}

/** Tuning for {@link HeartbeatingGitOperationRepository}. */
export interface HeartbeatingOptions extends ClaimOptions {
  /** How often a held operation's heartbeat is refreshed; the run loop's own interval. */
  readonly heartbeatIntervalMs: number;
  /**
   * Receives a failed refresh. The refresh is best-effort and retried on the next tick.
   *
   * @param error - Why it failed.
   * @param operationId - The operation it was for.
   */
  readonly onHeartbeatError?: (error: unknown, operationId: GitOperationId) => void;
  /**
   * Where the operations held here are announced to the run loop of this process, which hands them a
   * new claim instead of starting them a second time.
   */
  readonly heldHere?: OperationsHeldHere;
}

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
 * Should it be reclaimed all the same, because this process was suspended for a while, {@link run} is
 * what makes the call stop: from then on nothing it does goes through (see `claim.ts`).
 *
 * One instance per call: an operation left `RUNNING` by a use case that threw must not keep its
 * heartbeat, or nobody could ever pick it up. Every other method delegates unchanged.
 */
export class HeartbeatingGitOperationRepository implements GitOperationRepository {
  private readonly held = new Map<string, HeldOperation>();

  /**
   * @param inner - The repository every call is delegated to.
   * @param options - The refresh interval, and how long one answer is good for.
   */
  constructor(
    private readonly inner: GitOperationRepository,
    private readonly options: HeartbeatingOptions,
  ) {}

  /**
   * Runs a use case that works through this repository, so that it stops as soon as an operation it
   * holds was taken over, and lets go of every operation it still holds in the end.
   *
   * @param work - Runs the use case.
   * @returns Whatever the use case returns.
   */
  async run<T>(work: () => Promise<T>): Promise<T> {
    // Asked anew each time: the operation is claimed only in the course of the work.
    const everyHeld = new Claim(
      async () => {
        for (const { claim } of this.held.values()) await claim.confirm();
        return true;
      },
      { confirmedForMs: 0 },
    );
    try {
      return await runUnderClaim(everyHeld, work);
    } finally {
      this.stopAll();
    }
  }

  /** Stops every heartbeat this instance started. Idempotent. */
  stopAll(): void {
    for (const [operationId, { timer }] of this.held) {
      clearInterval(timer);
      this.options.heldHere?.letGo(operationId);
    }
    this.held.clear();
  }

  /**
   * Transitions the operation under the claim it is held with, then starts heartbeating it when it
   * entered `RUNNING` and stops when it left it.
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
    const holding = this.held.get(operationId.value);
    // A refresh still under way would find the operation ended and take that for a lost claim.
    await holding?.refreshing;
    const result = await this.inner.transition(
      operationId,
      toState,
      holding?.claimId ? { ...input, claimId: holding.claimId } : input,
    );
    if (!result.success) return result;
    if (holding) clearInterval(holding.timer);
    this.held.delete(operationId.value);
    this.options.heldHere?.letGo(operationId.value);
    if (toState === 'RUNNING') this.hold(result.value);
    return result;
  }

  /**
   * Records an operation that starts at once, and heartbeats it from then on.
   *
   * @param input - Forwarded unchanged; see the port.
   * @returns The running operation.
   */
  async begin(input: EnqueueGitOperationInput): Promise<GitOperation> {
    const operation = await this.inner.begin(input);
    this.hold(operation);
    return operation;
  }

  /** Starts keeping a running operation, which has just been claimed. */
  private hold({ id, claimId }: GitOperation): void {
    const claim = new Claim(() => this.inner.heartbeat(id, claimId ?? undefined), this.options);
    const holding: HeldOperation = {
      claim,
      claimId,
      refreshing: Promise.resolve(),
      timer: setInterval(() => {
        holding.refreshing = claim.refresh().catch((error: unknown) => this.options.onHeartbeatError?.(error, id));
      }, this.options.heartbeatIntervalMs),
    };
    this.held.set(id.value, holding);
    this.options.heldHere?.hold(id.value, (reclaimed) => {
      holding.claimId = reclaimed.claimId;
      claim.replace(() => this.inner.heartbeat(id, reclaimed.claimId ?? undefined));
    });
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
   * @param options - Forwarded unchanged; see the port.
   * @returns `action`'s result, or the in-progress refusal.
   */
  withGuard<T>(
    projectId: ProjectId,
    action: () => Promise<T>,
    options: GitGuardOptions,
  ): Promise<Result<T, GitOperationInProgressError>> {
    return this.inner.withGuard(projectId, action, options);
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
   * @param claimId - Forwarded unchanged; see the port.
   * @returns Whether the operation is still held.
   */
  heartbeat(operationId: GitOperationId, claimId?: string): Promise<boolean> {
    return this.inner.heartbeat(operationId, claimId);
  }

  /**
   * @param projectId - Forwarded unchanged; see the port.
   * @param purpose - Forwarded unchanged; see the port.
   * @returns Whether a git worker holds the project's guard right now for `purpose`.
   * @throws {Error} When the guard cannot be read.
   */
  isGuardedByWorkerFor(projectId: ProjectId, purpose: GitGuardPurpose): Promise<boolean> {
    return this.inner.isGuardedByWorkerFor(projectId, purpose);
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
