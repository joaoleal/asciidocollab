import { GitOperationInProgressError } from '@asciidocollab/domain';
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
  GitOperationKind,
  GitOperationRepository,
  GitOperationTransitionInput,
  GitOperationTransitionTarget,
  IllegalGitOperationTransitionError,
  ProjectId,
  Result,
} from '@asciidocollab/domain';

/** Tuning for {@link BackgroundFetchYieldingGitOperationRepository}. */
export interface BackgroundFetchYieldingOptions {
  /**
   * The longest a user's git action waits for a background refresh to get out of its way before it
   * is refused as usual. Must stay well inside the caller's own deadline (the API's RPC timeout for
   * a synchronous action, the HTTP request for a queued one). Default 15000 ms.
   */
  maxWaitMs?: number;
  /** How often the project's active operation is re-read while waiting. Default 250 ms. */
  pollMs?: number;
  /**
   * How long a refusal with NO visible active operation is retried before it stands. That state is
   * the project's guard lease being held by someone with no row to show for it yet: the background
   * refresher inserting its `FETCH` (its `enqueue` holds the lease across the insert), or another
   * short synchronous action. Both let go within moments; a longer hold is a real reason to refuse.
   * Counted from when that state is first seen, so time spent waiting for a `FETCH` does not use it
   * up. Also how long a `FETCH` may sit in the queue before it is withdrawn, counted from the start.
   * Default 2000 ms, capped by `maxWaitMs`.
   */
  leaseGraceMs?: number;
  /**
   * Pauses between re-reads. Defaults to a `setTimeout` promise; overridden only by tests.
   *
   * @param ms - How long to wait, in milliseconds.
   * @returns A promise settling once the wait is over.
   */
  sleep?: (ms: number) => Promise<void>;
  /** Reads the current time in epoch milliseconds. Defaults to `Date.now`; overridden only by tests. */
  now?: () => number;
}

/** The repository a {@link BackgroundFetchYieldingGitOperationRepository} wraps. */
export interface WithdrawableFetchRepository extends GitOperationRepository {
  /**
   * Takes the project's `FETCH` back out of the queue, provided no worker has started it.
   *
   * @param projectId - The project whose waiting refresh to withdraw.
   * @returns Whether there was one to withdraw.
   */
  withdrawQueuedFetch(projectId: ProjectId): Promise<boolean>;
}

const DEFAULT_MAX_WAIT_MS = 15_000;
const DEFAULT_POLL_MS = 250;
const DEFAULT_LEASE_GRACE_MS = 2000;

/** What a refused caller should do next: try again at once, or let the refusal stand. */
type YieldDecision = 'retry' | 'refuse';

/** How far one caller's wait has come. */
interface YieldWait {
  /** When the whole wait ends. */
  readonly overall: number;
  /** When a `FETCH` no worker has started yet is withdrawn rather than waited for. */
  readonly withdrawQueuedFrom: number;
  /** When a refusal with nothing visible stands; null while the last refusal had a visible cause. */
  unseenHolderUntil: number | null;
}

/**
 * A {@link GitOperationRepository} decorator that makes a member's git action wait for a background
 * remote refresh instead of being refused by it.
 *
 * A project has a single operation slot, and the background refresh takes it for a `FETCH` every few
 * seconds while somebody has the project open. Without this, a commit, pull, push, branch switch,
 * discard, amend or undo that happened to land in that window was refused with "another git operation
 * is in progress", and the member had to try again by hand for something they never started. A
 * `FETCH` only advances remote-tracking refs and finishes in seconds, so the action instead waits for
 * it (up to {@link BackgroundFetchYieldingOptions.maxWaitMs}) and then proceeds. Only a `FETCH` is
 * waited for: an operation another member started — a pull, a push, a conflict awaiting resolution —
 * is a real reason to refuse, and still is, immediately.
 *
 * A `FETCH` still waiting in the queue after {@link BackgroundFetchYieldingOptions.leaseGraceMs} is
 * withdrawn instead of waited for. The queue is shared by every project, so a refresh can sit behind
 * somebody else's import of a large repository for as long as that takes; a commit must not. Nothing
 * is lost: the scheduler treats a withdrawn refresh as never having happened and queues the next one.
 *
 * A refusal with no active operation visible at all is retried for a short grace
 * ({@link BackgroundFetchYieldingOptions.leaseGraceMs}): the refresher holds the project's guard
 * lease across its own `FETCH` insert, so for that instant a member's commit was refused by a
 * refresh nobody could see yet — and, without the grace, refused for good.
 *
 * Applies to {@link enqueue} for every kind except `FETCH` itself (a refresh never waits for another
 * refresh; single-flight simply skips it) and to {@link withGuard}. Every other method delegates
 * unchanged.
 */
export class BackgroundFetchYieldingGitOperationRepository implements GitOperationRepository {
  private readonly maxWaitMs: number;
  private readonly pollMs: number;
  private readonly leaseGraceMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  /**
   * @param inner - The repository every call is delegated to.
   * @param options - Wait bounds and test seams; see {@link BackgroundFetchYieldingOptions}.
   */
  constructor(
    private readonly inner: WithdrawableFetchRepository,
    options: BackgroundFetchYieldingOptions = {},
  ) {
    this.maxWaitMs = options.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
    this.pollMs = options.pollMs ?? DEFAULT_POLL_MS;
    this.leaseGraceMs = options.leaseGraceMs ?? DEFAULT_LEASE_GRACE_MS;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = options.now ?? Date.now;
  }

  /**
   * Enqueues the operation, first waiting out a background `FETCH` that holds the project's slot.
   *
   * @param input - The operation to enqueue.
   * @returns The persisted operation.
   * @throws {GitOperationInProgressError} When the project is busy with anything other than a
   *   background `FETCH`, or still busy once the wait is over.
   */
  async enqueue(input: EnqueueGitOperationInput): Promise<GitOperation> {
    if (input.kind === 'FETCH') return this.inner.enqueue(input);
    const wait = this.startWait();
    for (;;) {
      try {
        return await this.inner.enqueue(input);
      } catch (error) {
        if (!(error instanceof GitOperationInProgressError)) throw error;
        if ((await this.afterRefusal(input.projectId, wait)) === 'refuse') throw error;
      }
    }
  }

  /**
   * Runs `action` under the project's guard, first waiting out a background `FETCH` that holds it.
   *
   * @param projectId - The project to guard.
   * @param action - The action to run while holding the guard.
   * @param options - Forwarded unchanged; see the port.
   * @returns `action`'s result, or `GitOperationInProgressError` when the project is busy with
   *   anything other than a background `FETCH`, or still busy once the wait is over.
   */
  async withGuard<T>(
    projectId: ProjectId,
    action: () => Promise<T>,
    options: GitGuardOptions,
  ): Promise<Result<T, GitOperationInProgressError>> {
    const wait = this.startWait();
    for (;;) {
      const result = await this.inner.withGuard(projectId, action, options);
      if (result.success) return result;
      if ((await this.afterRefusal(projectId, wait)) === 'refuse') return result;
    }
  }

  /** Starts the clock on one caller's wait. */
  private startWait(): YieldWait {
    const start = this.now();
    return {
      overall: start + this.maxWaitMs,
      withdrawQueuedFrom: start + Math.min(this.leaseGraceMs, this.maxWaitMs),
      unseenHolderUntil: null,
    };
  }

  /**
   * Decides what a refused caller does next, from what holds the project's slot:
   *
   * - a `FETCH` — wait until it is gone (up to the overall deadline), then retry; one that no worker
   *   has started within the grace is withdrawn;
   * - nothing visible — the lease is held by an insert or a short action still in flight (the
   *   refresher's `enqueue` holds the lease across its insert, so its `FETCH` is invisible for that
   *   instant), or the `FETCH` that caused the refusal ended before it could be read: pause once
   *   and retry, until the grace counted from the first such refusal in a row is over;
   * - anything else — another member's operation, a real reason to refuse.
   *
   * @returns `retry` when the caller should try again now; `refuse` when the refusal stands.
   */
  private async afterRefusal(
    projectId: ProjectId,
    wait: YieldWait,
  ): Promise<YieldDecision> {
    const active = await this.inner.findActiveOperation(projectId);
    if (active === null) {
      const now = this.now();
      if (wait.unseenHolderUntil === null) wait.unseenHolderUntil = Math.min(now + this.leaseGraceMs, wait.overall);
      else if (now >= wait.unseenHolderUntil) return 'refuse';
      await this.sleep(this.pollMs);
      return 'retry';
    }
    if (active.kind !== 'FETCH') return 'refuse';
    wait.unseenHolderUntil = null;
    while (this.now() < wait.overall) {
      await this.sleep(this.pollMs);
      const current = await this.inner.findActiveOperation(projectId);
      if (current === null || current.kind !== 'FETCH') return 'retry';
      const stuckInQueue = current.state === 'QUEUED' && this.now() >= wait.withdrawQueuedFrom;
      if (stuckInQueue && (await this.inner.withdrawQueuedFetch(projectId))) return 'retry';
    }
    return 'refuse';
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
   * Never waits: its caller holds the project's guard, so no background refresh can be in the way.
   *
   * @param input - Forwarded unchanged; see the port.
   * @returns The running operation.
   */
  begin(input: EnqueueGitOperationInput): Promise<GitOperation> {
    return this.inner.begin(input);
  }

  /**
   * @param operationId - Forwarded unchanged; see the port.
   * @param toState - Forwarded unchanged; see the port.
   * @param input - Forwarded unchanged; see the port.
   * @returns The updated operation, or the illegal-transition refusal.
   */
  transition(
    operationId: GitOperationId,
    toState: GitOperationTransitionTarget,
    input?: GitOperationTransitionInput,
  ): Promise<Result<GitOperation, IllegalGitOperationTransitionError>> {
    return this.inner.transition(operationId, toState, input);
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
   * @returns The most recent matching operation, or null.
   */
  findMostRecentByKind(projectId: ProjectId, kind: GitOperationKind): Promise<GitOperation | null> {
    return this.inner.findMostRecentByKind(projectId, kind);
  }

  /**
   * @param projectId - Forwarded unchanged; see the port.
   * @param kinds - Forwarded unchanged; see the port.
   * @returns The most recent matching operation, or null.
   */
  findMostRecentByKinds(projectId: ProjectId, kinds: readonly GitOperationKind[]): Promise<GitOperation | null> {
    return this.inner.findMostRecentByKinds(projectId, kinds);
  }

  /**
   * @param projectId - Forwarded unchanged; see the port.
   * @param kinds - Forwarded unchanged; see the port.
   * @param limit - Forwarded unchanged; see the port.
   * @returns The matching operations, newest first.
   */
  findRecentByKinds(projectId: ProjectId, kinds: readonly GitOperationKind[], limit: number): Promise<GitOperation[]> {
    return this.inner.findRecentByKinds(projectId, kinds, limit);
  }

  /**
   * @param input - Forwarded unchanged; see the port.
   * @returns The persisted conflict.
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
   * @returns Resolves once the conflicts are cleared.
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
