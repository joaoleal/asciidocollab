import { GitOperation } from '../../entities/git-operation';
import { GitConflict } from '../../entities/git-conflict';
import { GitOperationId } from '../../value-objects/ids/git-operation-id';
import { GitConflictId } from '../../value-objects/ids/git-conflict-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import { UserId } from '../../value-objects/ids/user-id';
import { GitOperationKind } from '../../types/git-operation-kind';
import { GitOperationState } from '../../types/git-operation-state';
import { GitDriftSummary } from '../../types/git-drift-summary';
import { ConflictResolution } from '../../types/conflict-resolution';
import { GitOperationInProgressError } from '../../errors/git/git-operation-in-progress';
import { IllegalGitOperationTransitionError } from '../../errors/git/illegal-git-operation-transition';
import { GitConflictNotFoundError } from '../../errors/git/git-conflict-not-found';
import { Result } from '../../types/result';

/**
 * A state {@link GitOperationRepository.transition} may move an operation *to*. `QUEUED` is
 * excluded: it is produced only by `enqueue`, and the initial `QUEUED → RUNNING` move is
 * `claimNextQueued`'s job, not this method's — `transition` only covers what happens to an
 * operation once a worker already holds it.
 */
export type GitOperationTransitionTarget = Exclude<GitOperationState, 'QUEUED'>;

/** Input for {@link GitOperationRepository.transition}. */
export interface GitOperationTransitionInput {
  /**
   * Typed, safe error code to record: required when `toState` is `FAILED`, and on `ABORTED` the refusal
   * that ended an operation before it changed anything (so a caller that lost the answer can give it).
   */
  errorCode?: string;
  /**
   * Reconcile-drift summary to record. Meaningful only on a terminal `SUCCEEDED` move for a pull
   * whose reconcile hit drift; ignored otherwise. Surfaced to the triggering user.
   */
  driftSummary?: GitDriftSummary;
  /**
   * The claim the caller runs the operation under. Given, the move is refused once another worker has
   * claimed the operation, whose end is then that worker's to record.
   */
  claimId?: string;
}

/**
 * The `GitOperation` state machine's legal transitions (data-model.md), as the edges reachable
 * through {@link GitOperationRepository.transition}: keyed by the operation's *current* state,
 * valued by the states it may legally move to from there. The single source of truth every
 * `GitOperationRepository` implementation (the in-memory fake and the Prisma adapter) validates
 * against, so the three stay in sync.
 *
 * `QUEUED` has no outgoing edges here (its move to `RUNNING` is `claimNextQueued`'s), and no
 * state transitions out of a terminal one (`SUCCEEDED`/`FAILED`/`ABORTED`).
 */
export const GIT_OPERATION_LEGAL_TRANSITIONS: Readonly<Record<GitOperationState, readonly GitOperationTransitionTarget[]>> = {
  QUEUED: [],
  RUNNING: ['SUCCEEDED', 'FAILED', 'ABORTED', 'AWAITING_CONFLICT'],
  AWAITING_CONFLICT: ['RUNNING'],
  SUCCEEDED: [],
  FAILED: [],
  ABORTED: [],
};

/** Input for enqueuing a new whole-project git operation. */
export interface EnqueueGitOperationInput {
  /** The project the operation acts on. */
  projectId: ProjectId;
  /** The kind of git action being performed. */
  kind: GitOperationKind;
  /** The user who triggered this operation. */
  triggeredByUserId: UserId;
  /** The branch this operation targets, when applicable. */
  branch?: string | null;
  /**
   * For a push, the exact commits it may send, newest first, as listed to the person who approved it.
   * The worker pushes only while `branch` is checked out and these are exactly its outgoing commits.
   */
  expectedCommits?: readonly string[];
  /**
   * Writes what the operation will read once it runs (the repository link, the credential). Called by
   * {@link GitOperationRepository.enqueue} only once it is certain the operation will be queued: no
   * other operation is active and nothing else holds the project, so a refused request never
   * overwrites what a running one uses. A rejection refuses the enqueue with the same error. It is
   * not called by {@link GitOperationRepository.begin}.
   *
   * @returns Once everything is written.
   */
  beforeQueued?: () => Promise<void>;
}

/** Input for recording a new conflicting file on an operation. */
export interface CreateGitConflictInput {
  /** The operation during which this conflict arose. */
  operationId: GitOperationId;
  /** Project-relative path of the conflicting file. */
  path: string;
  /** Whether the file is binary (no textual three-way diff is possible). */
  isBinary?: boolean;
}

/**
 * Every change that may hold a project's git guard, recorded with the guard so a caller can tell what
 * its holder is doing: the synchronous git changes, and `ENQUEUE` for the moment an operation is queued.
 */
export const GIT_GUARD_PURPOSES = [
  'CONNECT',
  'DISCONNECT',
  'REATTACH',
  'INITIALIZE',
  'STAGE',
  'COMMIT',
  'AMEND',
  'DISCARD',
  'UNDO_PULL',
  'ENQUEUE',
] as const;

/** One of {@link GIT_GUARD_PURPOSES}. */
export type GitGuardPurpose = (typeof GIT_GUARD_PURPOSES)[number];

/** How {@link GitOperationRepository.withGuard} is to hold a project's guard. */
export interface GitGuardOptions {
  /** The change the guard is held for, recorded with it. */
  readonly purpose: GitGuardPurpose;
  /**
   * The id of the operation currently running the action, when there is one. A queued operation (e.g.
   * `INITIALIZE`) is claimed into `RUNNING` before its use case ever takes the guard, so the plain
   * active-operation check would find that very row and report the operation as conflicting with
   * itself. Passing the operation's own id excludes it from the check, so it only fails on a genuinely
   * different active operation; no guard is taken then. Omitted by every synchronous caller, which
   * never holds a claimed operation row of its own.
   */
  readonly excludeOperationId?: GitOperationId;
}

/**
 * Persists and dispatches `GitOperation` work items, and their `GitConflict`
 * children. This port is the durable work-list a pool of workers pulls from
 * (`claimNextQueued`), the liveness tracker that lets a crashed worker's claim
 * be reclaimed (the stale-heartbeat sweep folded into that same call), and the
 * single-flight guard (`withGuard`) that short mutating operations use instead
 * of going through the full queue.
 *
 * The real adapter claims work with `SELECT … FOR UPDATE SKIP LOCKED` against a
 * partial-unique index on `(projectId) WHERE state IN (QUEUED, RUNNING,
 * AWAITING_CONFLICT)`; this port only expresses the contract, not that
 * mechanism.
 */
export interface GitOperationRepository {
  /**
   * Enqueues a new operation in the `QUEUED` state.
   *
   * @param input - The operation to enqueue, and what to write first once it is sure to be queued.
   * @returns The persisted operation, with its assigned id and creation time.
   * @throws {GitOperationInProgressError} When the project already has an active operation, or a
   *   synchronous {@link withGuard} action is in flight for it; `input.beforeQueued` is not called.
   * @throws {ProjectNotFoundError} When the project does not exist (any more).
   * @throws {Error} Whatever `input.beforeQueued` rejects with; nothing is queued then.
   */
  enqueue(input: EnqueueGitOperationInput): Promise<GitOperation>;

  /**
   * Atomically claims the next unit of work for a worker: the oldest `QUEUED`
   * operation, or — if none is queued — the oldest `RUNNING` operation whose
   * heartbeat has gone stale (its worker is presumed crashed). A `RUNNING`
   * operation whose heartbeat is still fresh is left alone, and so is a stale one that
   * another worker identity claimed: that worker may only be suspended, and resumes it
   * itself. One that no identity holds any more (an operator released it) is anybody's.
   *
   * @param staleHeartbeatAfterMs - How long a `RUNNING` operation may go
   *   without a heartbeat before it is considered abandoned and reclaimable.
   * @returns The claimed operation (now `RUNNING`, with a freshened
   *   heartbeat and a new {@link GitOperation.claimId}), or null when there is no work to claim.
   */
  claimNextQueued(staleHeartbeatAfterMs: number): Promise<GitOperation | null>;

  /**
   * Refreshes the heartbeat of a running operation, signalling that its
   * worker is still alive, and tells that worker whether the operation is still its own.
   *
   * @param operationId - The operation whose heartbeat to refresh.
   * @param claimId - The claim the caller runs the operation under. Given, the heartbeat of an
   *   operation that another worker has claimed since is left alone.
   * @returns Whether there was such a running operation to refresh. A worker told `false` must stop.
   */
  heartbeat(operationId: GitOperationId, claimId?: string): Promise<boolean>;

  /**
   * Records an operation that starts at once: `RUNNING`, with a fresh heartbeat and a claim. For a
   * synchronous action that is about to change the project's files, so that the change is visible to
   * everybody else who writes them, and is picked up by a worker should this one stop half-way.
   *
   * Call it only from within {@link withGuard}: the guard is what keeps other work out until the
   * operation is recorded.
   *
   * @param input - The operation to record.
   * @returns The running operation.
   * @throws {GitOperationInProgressError} When the project already has an active operation.
   * @throws {ProjectNotFoundError} When the project does not exist (any more).
   */
  begin(input: EnqueueGitOperationInput): Promise<GitOperation>;

  /**
   * Moves an operation to a new state, validating the move against
   * {@link GIT_OPERATION_LEGAL_TRANSITIONS}. Sets `finishedAt` and `progress = 100` when `toState`
   * is terminal (`SUCCEEDED`/`FAILED`/`ABORTED`); records `errorCode` only when `toState` is
   * `FAILED` or `ABORTED` (cleared to null for every other target). Moving to `RUNNING` is a claim: it freshens the
   * heartbeat and gives the operation a new {@link GitOperation.claimId}.
   *
   * @param operationId - The operation to transition.
   * @param toState - The state to move it to.
   * @param input - `errorCode`, required when `toState` is `FAILED` and kept on `ABORTED`.
   * @returns The updated operation, or an `IllegalGitOperationTransitionError` when the move is
   *   not a legal edge from the operation's current state, the operation does not exist, or it is no
   *   longer held under the given claim.
   */
  transition(
    operationId: GitOperationId,
    toState: GitOperationTransitionTarget,
    input?: GitOperationTransitionInput,
  ): Promise<Result<GitOperation, IllegalGitOperationTransitionError>>;

  /**
   * Runs `action` only if the project has no active operation (`QUEUED`,
   * `RUNNING`, or `AWAITING_CONFLICT`); otherwise fails without calling
   * `action`. This is the single-flight guard short mutating operations
   * (stage, commit, discard, amend) use so they respect the same
   * one-op-per-project rule as the queue, without needing a long-lived
   * `GitOperation` row of their own.
   *
   * While a synchronous guarded `action` runs, a second synchronous `withGuard` and any `enqueue`
   * for the same project are refused. The guard must never hold anything `action` itself needs:
   * `action` writes through the ordinary repositories (it may update or delete the project's
   * `GitRepository` link, its credential, audit rows…), and an implementation that locked any of
   * those for the guard's duration would make such an action wait on its own guard.
   *
   * @param projectId - The project to guard.
   * @param action - The action to run while holding the guard.
   * @param options - What the guard is held for, recorded with it, and the operation running
   *   `action`, if any (see {@link GitGuardOptions}).
   * @returns `action`'s result on success, or `GitOperationInProgressError`
   *   when another operation is already active for the project.
   */
  withGuard<T>(
    projectId: ProjectId,
    action: () => Promise<T>,
    options: GitGuardOptions,
  ): Promise<Result<T, GitOperationInProgressError>>;

  /**
   * Tells whether a git worker holds the project's guard right now for `purpose`. A synchronous
   * {@link withGuard} action leaves no operation row behind, so this is the only way for a caller whose
   * request to the worker went unanswered (a connect, say) to learn that the worker is still at it, and
   * at that very change rather than another.
   *
   * @param projectId - The project to look at.
   * @param purpose - The change the caller asked for.
   * @returns True while a worker holds the project's guard for `purpose`; false when nobody does, only
   *   the API does, or the holder is doing something else.
   * @throws {Error} When the guard cannot be read.
   */
  isGuardedByWorkerFor(projectId: ProjectId, purpose: GitGuardPurpose): Promise<boolean>;

  /**
   * Finds the project's current active operation — the one in `QUEUED`, `RUNNING`, or
   * `AWAITING_CONFLICT` state, if any (at most one can exist per project). Used by the write-lock
   * check on file-tree mutations and new collaboration/edit sessions to detect whether a
   * content-changing operation is in progress, without running (or blocking on) `withGuard`'s
   * conditional-insert path.
   *
   * @param projectId - The project to check.
   * @returns The active operation, or null when the project has none.
   */
  findActiveOperation(projectId: ProjectId): Promise<GitOperation | null>;

  /**
   * Reads back a single operation by id, in whatever state it currently holds — active or
   * terminal. Used by the progress-polling status read, which needs to see a finished operation's
   * final `state`/`progress`/`errorCode` too, not just the currently-active one.
   *
   * @param operationId - The operation to read.
   * @returns The operation, or null if none exists with that id.
   */
  findById(operationId: GitOperationId): Promise<GitOperation | null>;

  /**
   * Reads back the most recently created operation of the given kind for a project, in whatever
   * state it currently holds. Used to locate an already-terminal operation (for example a
   * `SUCCEEDED` `PULL` with no active row left) that a later action still needs to reference — an
   * undo of a clean pull is the first caller.
   *
   * @param projectId - The project to search.
   * @param kind - The operation kind to match.
   * @returns The most recently created matching operation, or null when none exists.
   */
  findMostRecentByKind(projectId: ProjectId, kind: GitOperationKind): Promise<GitOperation | null>;

  /**
   * Reads back the most recently created operation whose kind is one of `kinds` for a project, in
   * whatever state it currently holds — the set-valued sibling of {@link findMostRecentByKind}, with
   * identical ordering (most-recently-created wins). Used to locate an already-terminal operation
   * across a family of related kinds that a later action still needs to reference — undoing the most
   * recent cleanly-succeeded content operation (a pull OR a branch switch) is the first caller.
   *
   * @param projectId - The project to search.
   * @param kinds - The operation kinds to match; an operation qualifies if its kind is any of them.
   * @returns The most recently created operation whose kind is in `kinds`, or null when none exists.
   */
  findMostRecentByKinds(
    projectId: ProjectId,
    kinds: readonly GitOperationKind[],
  ): Promise<GitOperation | null>;

  /**
   * Reads back a project's most-recently created operations whose kind is one of `kinds`, newest
   * first, capped at `limit`. The list-valued companion to {@link findMostRecentByKinds} (same
   * filter and ordering, more than one row): used where a caller must scan past the single newest
   * match — the undo-ref sweep walks recent content ops to find the newest one that still has a
   * retained undo snapshot, skipping any that failed before recording one.
   *
   * @param projectId - The project to search.
   * @param kinds - The operation kinds to match; an operation qualifies if its kind is any of them.
   * @param limit - The maximum number of operations to return; must be >= 1.
   * @returns The matching operations, most-recently-created first, at most `limit` of them; empty
   *   when none exists.
   */
  findRecentByKinds(
    projectId: ProjectId,
    kinds: readonly GitOperationKind[],
    limit: number,
  ): Promise<GitOperation[]>;

  /**
   * Records a file an operation needs a decision for. One already recorded for the same path is
   * re-opened instead: its resolution is dropped, because it was made for other content.
   *
   * @param input - The conflict to record.
   * @returns The persisted, unresolved conflict.
   */
  createConflict(input: CreateGitConflictInput): Promise<GitConflict>;

  /**
   * Lists all conflicts recorded for an operation, resolved or not.
   *
   * @param operationId - The operation whose conflicts to list.
   * @returns The operation's conflicts, in the order they were recorded.
   */
  listConflicts(operationId: GitOperationId): Promise<GitConflict[]>;

  /**
   * Reads back a single conflict by id.
   *
   * @param conflictId - The conflict to read.
   * @returns The conflict, or null if none exists with that id.
   */
  getConflict(conflictId: GitConflictId): Promise<GitConflict | null>;

  /**
   * Removes every conflict recorded for an operation, for example once all of
   * an operation's conflicts have been resolved and landed.
   *
   * @param operationId - The operation whose conflicts to clear.
   * @returns A promise that resolves once the conflicts have been cleared.
   */
  clearConflicts(operationId: GitOperationId): Promise<void>;

  /**
   * Records a per-file resolution decision: sets `resolved = true` and `resolution` on the
   * conflict recorded for `(operationId, path)`. Idempotent — re-resolving the same path
   * overwrites its prior choice. The merged bytes, when `resolution === 'merged'`, live in the
   * `ConflictStageStore`, not here.
   *
   * @param operationId - The operation the conflict belongs to.
   * @param path - The conflicting file's path.
   * @param resolution - The chosen resolution.
   * @returns The updated conflict, or a `GitConflictNotFoundError` when no conflict is recorded
   *   for that `(operationId, path)`.
   */
  resolveConflict(
    operationId: GitOperationId,
    path: string,
    resolution: ConflictResolution,
  ): Promise<Result<GitConflict, GitConflictNotFoundError>>;
}
