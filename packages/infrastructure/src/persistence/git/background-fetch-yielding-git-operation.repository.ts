import { GitOperationInProgressError } from '@asciidocollab/domain';
import type {
  ConflictResolution,
  CreateGitConflictInput,
  EnqueueGitOperationInput,
  GitConflict,
  GitConflictId,
  GitConflictNotFoundError,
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
   * Pauses between re-reads. Defaults to a `setTimeout` promise; overridden only by tests.
   *
   * @param ms - How long to wait, in milliseconds.
   * @returns A promise settling once the wait is over.
   */
  sleep?: (ms: number) => Promise<void>;
  /** Reads the current time in epoch milliseconds. Defaults to `Date.now`; overridden only by tests. */
  now?: () => number;
}

const DEFAULT_MAX_WAIT_MS = 15_000;
const DEFAULT_POLL_MS = 250;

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
 * Applies to {@link enqueue} for every kind except `FETCH` itself (a refresh never waits for another
 * refresh; single-flight simply skips it) and to {@link withGuard}. Every other method delegates
 * unchanged.
 */
export class BackgroundFetchYieldingGitOperationRepository implements GitOperationRepository {
  private readonly maxWaitMs: number;
  private readonly pollMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  /**
   * @param inner - The repository every call is delegated to.
   * @param options - Wait bounds and test seams; see {@link BackgroundFetchYieldingOptions}.
   */
  constructor(
    private readonly inner: GitOperationRepository,
    options: BackgroundFetchYieldingOptions = {},
  ) {
    this.maxWaitMs = options.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
    this.pollMs = options.pollMs ?? DEFAULT_POLL_MS;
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
    const deadline = this.now() + this.maxWaitMs;
    for (;;) {
      try {
        return await this.inner.enqueue(input);
      } catch (error) {
        if (!(error instanceof GitOperationInProgressError)) throw error;
        if (!(await this.waitedForFetch(input.projectId, deadline))) throw error;
      }
    }
  }

  /**
   * Runs `action` under the project's guard, first waiting out a background `FETCH` that holds it.
   *
   * @param projectId - The project to guard.
   * @param action - The action to run while holding the guard.
   * @param excludeOperationId - Forwarded unchanged; see the port.
   * @returns `action`'s result, or `GitOperationInProgressError` when the project is busy with
   *   anything other than a background `FETCH`, or still busy once the wait is over.
   */
  async withGuard<T>(
    projectId: ProjectId,
    action: () => Promise<T>,
    excludeOperationId?: GitOperationId,
  ): Promise<Result<T, GitOperationInProgressError>> {
    const deadline = this.now() + this.maxWaitMs;
    for (;;) {
      const result = await this.inner.withGuard(projectId, action, excludeOperationId);
      if (result.success) return result;
      if (!(await this.waitedForFetch(projectId, deadline))) return result;
    }
  }

  /**
   * When the project's active operation is a `FETCH`, waits until it is gone (or `deadline` passes).
   *
   * @returns True when a `FETCH` was holding the slot and has since let go of it — the caller should
   *   try again; false when something else holds it, or the `FETCH` outlasted the deadline.
   */
  private async waitedForFetch(projectId: ProjectId, deadline: number): Promise<boolean> {
    if (!(await this.isFetchActive(projectId))) return false;
    while (this.now() < deadline) {
      await this.sleep(this.pollMs);
      if (!(await this.isFetchActive(projectId))) return true;
    }
    return false;
  }

  private async isFetchActive(projectId: ProjectId): Promise<boolean> {
    const active = await this.inner.findActiveOperation(projectId);
    return active !== null && active.kind === 'FETCH';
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
   * @returns Resolves once the heartbeat is refreshed.
   */
  heartbeat(operationId: GitOperationId): Promise<void> {
    return this.inner.heartbeat(operationId);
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
