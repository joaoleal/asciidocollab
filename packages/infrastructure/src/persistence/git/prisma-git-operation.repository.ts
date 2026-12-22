import { randomUUID } from 'crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import {
  GitOperation,
  GitConflict,
  GitOperationId,
  GitConflictId,
  ProjectId,
  UserId,
  ACTIVE_GIT_OPERATION_STATES,
  TERMINAL_GIT_OPERATION_STATES,
  GIT_OPERATION_LEGAL_TRANSITIONS,
  GitOperationInProgressError,
  ProjectNotFoundError,
  IllegalGitOperationTransitionError,
  GitConflictNotFoundError,
} from '@asciidocollab/domain';
import type {
  GitGuardOptions,
  GitGuardPurpose,
  GitOperationKind,
  GitOperationState,
  ConflictResolution,
  CreateGitConflictInput,
  EnqueueGitOperationInput,
  GitOperationTransitionInput,
  GitOperationTransitionTarget,
  GitDriftSummary,
  GitDriftAnomaly,
  Result,
} from '@asciidocollab/domain';
import { PrismaGitProjectLock, type RunWhileHeld } from './prisma-git-project-lock';
import { isForeignKeyViolation } from './prisma-constraint-errors';
import type { WithdrawableFetchRepository } from './background-fetch-yielding-git-operation.repository';

/**
 * Tuning for the per-project guard lease `withGuard` holds while a synchronous action runs (and
 * `enqueue` holds for the instant of its insert). See {@link PrismaGitProjectLock}.
 */
export interface PrismaGitOperationRepositoryOptions {
  /**
   * How long a guard lease stays valid without renewal — the longest an API process that crashed
   * mid-action keeps its project blocked (a git worker's lease waits for that worker or its release).
   * Default 30000 ms.
   */
  guardLeaseTtlMs?: number;
  /** How often a running guarded action renews its lease. Default 5000 ms. */
  guardLeaseRenewEveryMs?: number;
  /** Runs each guarded action; see {@link GitProjectLockOptions.whileHeld}. */
  runGuarded?: RunWhileHeld;
  /**
   * The git-worker identity (`ASCIIDOCOLLAB_GIT_WORKER_ID`) this repository claims for. Every operation
   * it moves into `RUNNING` is recorded as that identity's, and {@link PrismaGitOperationRepository.claimNextQueued}
   * resumes a stale `RUNNING` operation only when it is this identity's or nobody's. The project guard
   * leases it takes are recorded under it too, and an expired one is taken over likewise only when it
   * is this identity's or nobody's. Omitted (the API), operations and leases it takes belong to nobody
   * and it resumes or takes over only those.
   */
  workerId?: string;
}

const DEFAULT_GUARD_LEASE_TTL_MS = 30_000;
const DEFAULT_GUARD_LEASE_RENEW_EVERY_MS = 5000;

/** Row shape shared by `gitOperation` delegate reads and the raw `claimNextQueued` query — identical because no `@map` renames a column. */
type GitOperationRow = {
  id: string;
  projectId: string;
  kind: GitOperationKind;
  state: GitOperationState;
  branch: string | null;
  expectedCommits: string[] | null;
  triggeredByUserId: string;
  progress: number;
  heartbeatAt: Date | null;
  claimId: string | null;
  workerId: string | null;
  errorCode: string | null;
  driftSummary: Prisma.JsonValue | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  createdAt: Date;
};

/** Whether a guarded `action` ran (and with what result) or was refused by an already-active operation. */
type GuardedRun<T> = { ran: false } | { ran: true; value: T };

type GitConflictRow = {
  id: string;
  operationId: string;
  path: string;
  isBinary: boolean;
  resolved: boolean;
  resolution: string | null;
  createdAt: Date;
};

/**
 * Prisma-backed implementation of the `GitOperationRepository` port: the durable work-list
 * (`enqueue`/`claimNextQueued`), the liveness/heartbeat mechanism, the single-flight guard
 * (`withGuard`), and `GitConflict` CRUD.
 *
 * ## `claimNextQueued` — the sanctioned SKIP LOCKED raw-SQL exemption
 * Claims the next unit of work with a single, atomic `SELECT … FOR UPDATE SKIP LOCKED` (folded into
 * an `UPDATE … FROM` so the claim and the RUNNING transition happen in the same statement) —
 * Architecture Constitution 2.6.0's documented raw-SQL exemption, confined to this one method. All
 * values are bound parameters (`$queryRaw` tagged-template interpolation); nothing is ever
 * string-concatenated into the SQL text.
 *
 * ## `withGuard` — index-backed for async queued ops, lease-guarded for everyone else
 * Single-flight rests on the `GitOperation_one_active_per_project` partial-unique index on
 * `GitOperation(projectId) WHERE state IN (QUEUED, RUNNING, AWAITING_CONFLICT)` (added by the
 * initial `0_init` migration; the statement is also captured at
 * `git-operation-active-op-unique-index.sql`, alongside this file). `withGuard` has two call shapes:
 *
 * **`excludeOperationId` given (every async, queue-claimed caller — currently only
 * `InitializeRepositoryUseCase`).** The caller already holds the project's one-and-only active
 * `GitOperation` row (claimed into `RUNNING` by `claimNextQueued` before `withGuard` is ever
 * called), and the index guarantees no *other* active row can exist alongside it, while every
 * synchronous guard is refused by its active-operation check. So `action` simply runs, holding
 * nothing: `{ success: true, value: await action() }`, or `action`'s own throw, unchanged.
 *
 * **`excludeOperationId` omitted (every synchronous caller — stage/commit/discard/amend/connect/
 * disconnect/undo-pull).** These callers hold no `GitOperation` row, so the index has nothing to key
 * single-flight off. They take the project's guard lease instead — a `GitProjectLock` row, see
 * {@link PrismaGitProjectLock} — and, holding it:
 *
 * 1. Check for an existing active `GitOperation` (`QUEUED`/`RUNNING`/`AWAITING_CONFLICT`), so the
 *    guard respects a long-running queued/running op, not just other guards;
 * 2. Run `action`, renewing the lease until it settles, then release it. The lease covers the whole
 *    action, not just the instant of the check — a check-then-release-then-run design would let a
 *    second caller slip in and run concurrently with the first's `action`.
 *
 * A second guard on the same project fails to take the lease and is refused at once with
 * `GitOperationInProgressError`; it never waits and never runs its `action`.
 *
 * `enqueue` inserts its operation while holding the same lease, then releases it. Either it finds the
 * lease held by a guarded action and is refused, or its operation is committed before the lease is
 * free again — and the next guard's active-operation check then sees it. So a guarded action and a
 * queued operation never run together, from any number of processes.
 *
 * **Why a lease row, and not a row lock or an advisory lock.** `action` writes through the ordinary
 * repositories — the project's `GitRepository` link, its credential, `GitOperation` rows, audit rows.
 * An earlier version guarded by "touching" the `GitRepository` row inside a `SERIALIZABLE`
 * transaction, which left that row write-locked until the transaction ended: any action that wrote
 * the same row (disconnect, undo) waited on its own guard until Prisma expired the transaction
 * (P2028), failing the operation. The lease lives in a table no action writes, so nothing an action
 * does can wait on it. It also holds no database transaction open while `action` does git or network
 * work, and needs no raw SQL — the next version, a transaction-scoped advisory lock, needed both.
 * A crashed holder's lease expires on its own (see {@link PrismaGitProjectLock}).
 *
 * The index also backstops this path: a stray `gitOperation.create` that bypasses `enqueue`
 * altogether (a bug, not a supported path) would still fail at the DB with a unique-violation
 * rather than silently creating a second active operation.
 */
export class PrismaGitOperationRepository implements WithdrawableFetchRepository {
  private readonly guardLock: PrismaGitProjectLock;
  private readonly workerId: string | null;

  /**
   * @param prisma - The Prisma client used for database operations.
   * @param options - Lifetime and renewal cadence of the per-project guard lease.
   */
  constructor(
    private readonly prisma: PrismaClient,
    options: PrismaGitOperationRepositoryOptions = {},
  ) {
    this.workerId = options.workerId ?? null;
    this.guardLock = new PrismaGitProjectLock(prisma, {
      leaseTtlMs: options.guardLeaseTtlMs ?? DEFAULT_GUARD_LEASE_TTL_MS,
      renewEveryMs: options.guardLeaseRenewEveryMs ?? DEFAULT_GUARD_LEASE_RENEW_EVERY_MS,
      whileHeld: options.runGuarded,
      workerId: options.workerId,
    });
  }

  /**
   * Enqueues a new operation in the QUEUED state (the schema column default). A concurrent enqueue
   * for a project that already has an active operation violates the `GitOperation_one_active_per_project`
   * partial-unique index and surfaces from Prisma as a P2002 unique-constraint violation; this maps
   * that specific violation to the same `GitOperationInProgressError` `withGuard` reports for an
   * in-progress operation, rather than letting the raw Prisma error escape. The insert also runs
   * while holding the project's guard lease, so it is refused the same way while a synchronous
   * `withGuard` action holds that lease (see class docs). A project deleted meanwhile breaks the
   * insert's only foreign key, which is reported as `ProjectNotFoundError`.
   *
   * `input.beforeQueued` runs under the same lease, after a read has found no active operation, so
   * what it writes can only be read by the operation queued right after it. The insert itself commits
   * only while the lease is still this call's, so a caller that stalled past its lease queues nothing.
   */
  async enqueue(input: EnqueueGitOperationInput): Promise<GitOperation> {
    try {
      const outcome = await this.guardLock.runExclusive(input.projectId.value, 'ENQUEUE', async (lease) => {
        if (input.beforeQueued !== undefined) {
          const active = await this.prisma.gitOperation.findFirst({
            where: { projectId: input.projectId.value, state: { in: [...ACTIVE_GIT_OPERATION_STATES] } },
            select: { id: true },
          });
          if (active) throw new GitOperationInProgressError();
          await input.beforeQueued();
        }
        // Fenced by the lease: a holder that stalled until somebody else took its lease over queues
        // nothing beside whatever that successor runs.
        const inserted = await lease.writeWhileHeld((transaction) =>
          transaction.gitOperation.create({
            data: {
              projectId: input.projectId.value,
              kind: input.kind,
              triggeredByUserId: input.triggeredByUserId.value,
              branch: input.branch ?? null,
              expectedCommits: [...(input.expectedCommits ?? [])],
            },
          }),
        );
        if (!inserted.held) throw new GitOperationInProgressError();
        return inserted.value;
      });
      if (!outcome.acquired) throw new GitOperationInProgressError();
      return toDomainGitOperation(outcome.value);
    } catch (error) {
      if (isUniqueConstraintViolation(error)) {
        throw new GitOperationInProgressError();
      }
      if (isForeignKeyViolation(error)) throw new ProjectNotFoundError(input.projectId.value);
      throw error;
    }
  }

  /**
   * Inserts an operation that is running already. The partial unique index refuses it while the project
   * has another active one; unlike {@link enqueue} it takes no lease, which its caller holds.
   */
  async begin(input: EnqueueGitOperationInput): Promise<GitOperation> {
    const now = new Date();
    try {
      const record = await this.prisma.gitOperation.create({
        data: {
          projectId: input.projectId.value,
          kind: input.kind,
          triggeredByUserId: input.triggeredByUserId.value,
          branch: input.branch ?? null,
          expectedCommits: [...(input.expectedCommits ?? [])],
          state: 'RUNNING',
          heartbeatAt: now,
          startedAt: now,
          claimId: randomUUID(),
          workerId: this.workerId,
        },
      });
      return toDomainGitOperation(record);
    } catch (error) {
      if (isUniqueConstraintViolation(error)) throw new GitOperationInProgressError();
      if (isForeignKeyViolation(error)) throw new ProjectNotFoundError(input.projectId.value);
      throw error;
    }
  }

  /**
   * Atomically claims the oldest QUEUED operation, or — if none is queued — the oldest RUNNING
   * operation whose heartbeat is stale, via one `SELECT … FOR UPDATE SKIP LOCKED` folded into the
   * claiming `UPDATE`. See the class docs for why this is the one place raw SQL is used.
   *
   * A stale RUNNING operation is resumed only by the worker identity that claimed it, or by anyone once
   * nobody holds it (an operator released it). Another identity's never: its worker may only be
   * suspended, and a step it had already confirmed would still land after the takeover.
   */
  async claimNextQueued(staleHeartbeatAfterMs: number): Promise<GitOperation | null> {
    const now = new Date();
    const staleBefore = new Date(now.getTime() - staleHeartbeatAfterMs);

    const rows = await this.prisma.$queryRaw<GitOperationRow[]>`
      WITH candidate AS (
        SELECT "id"
        FROM "GitOperation"
        WHERE "state" = 'QUEUED'::"GitOperationState"
           OR (
             "state" = 'RUNNING'::"GitOperationState"
             AND ("heartbeatAt" IS NULL OR "heartbeatAt" < ${staleBefore})
             AND ("workerId" IS NULL OR "workerId" = ${this.workerId})
           )
        ORDER BY ("state" = 'QUEUED'::"GitOperationState") DESC, "createdAt" ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      UPDATE "GitOperation" AS g
      SET
        "state" = 'RUNNING'::"GitOperationState",
        "heartbeatAt" = ${now},
        "claimId" = ${randomUUID()}::uuid,
        "workerId" = ${this.workerId},
        "startedAt" = COALESCE(g."startedAt", ${now})
      FROM candidate
      WHERE g."id" = candidate."id"
      RETURNING
        g."id", g."projectId", g."kind", g."state", g."branch", g."expectedCommits", g."triggeredByUserId",
        g."progress", g."heartbeatAt", g."claimId", g."workerId", g."errorCode", g."driftSummary", g."startedAt", g."finishedAt", g."createdAt";
    `;

    const [row] = rows;
    return row ? toDomainGitOperation(row) : null;
  }

  /** Refreshes the heartbeat of a running operation, in one conditional update that also tells whether it is still held. */
  async heartbeat(operationId: GitOperationId, claimId?: string): Promise<boolean> {
    const refreshed = await this.prisma.gitOperation.updateMany({
      where: { id: operationId.value, state: 'RUNNING', ...(claimId === undefined ? {} : { claimId }) },
      data: { heartbeatAt: new Date() },
    });
    return refreshed.count > 0;
  }

  /**
   * Ends the project's `FETCH` as `ABORTED` if it is still queued. One conditional update, so a worker
   * claiming it at the same moment either gets it or finds it gone, never both.
   *
   * @param projectId - The project whose waiting refresh to withdraw.
   * @returns Whether there was one to withdraw.
   */
  async withdrawQueuedFetch(projectId: ProjectId): Promise<boolean> {
    const withdrawn = await this.prisma.gitOperation.updateMany({
      where: { projectId: projectId.value, kind: 'FETCH', state: 'QUEUED' },
      data: { state: 'ABORTED', finishedAt: new Date() },
    });
    return withdrawn.count > 0;
  }

  /**
   * Moves an operation to a new state, validating the move with a single conditional `updateMany`
   * (`WHERE id = … AND state IN (<legal source states for toState>)`) — race-safe against a
   * concurrent transition attempt on the same row without needing a transaction, the same
   * `GIT_OPERATION_LEGAL_TRANSITIONS` table the in-memory fake validates against.
   */
  async transition(
    operationId: GitOperationId,
    toState: GitOperationTransitionTarget,
    input: GitOperationTransitionInput = {},
  ): Promise<Result<GitOperation, IllegalGitOperationTransitionError>> {
    const legalFromStates = legalSourceStatesFor(toState);
    const isTerminal = TERMINAL_GIT_OPERATION_STATES.includes(toState);
    const now = new Date();

    const updated = await this.prisma.gitOperation.updateMany({
      where: {
        id: operationId.value,
        state: { in: legalFromStates },
        ...(input.claimId === undefined ? {} : { claimId: input.claimId }),
      },
      data: {
        state: toState,
        // Resuming into RUNNING (e.g. AWAITING_CONFLICT → RUNNING when a conflict is resolved) must
        // refresh liveness: the operation was last beaten while first claimed and, after minutes in
        // AWAITING_CONFLICT, that heartbeat is stale — `claimNextQueued` reclaims stale RUNNING rows,
        // so without this a second worker could re-claim and double-execute the operation.
        // It is a claim like any other, so it gets an id of its own, and the time spent waiting for the
        // user is no running time.
        ...(toState === 'RUNNING' ? { heartbeatAt: now, startedAt: now, claimId: randomUUID(), workerId: this.workerId } : {}),
        errorCode: toState === 'FAILED' || toState === 'ABORTED' ? (input.errorCode ?? null) : null,
        // Recorded only on a terminal SUCCEEDED move carrying a summary (a pull whose reconcile hit
        // drift); every other move clears it back to null so a row's summary reflects its final run.
        driftSummary:
          toState === 'SUCCEEDED' && input.driftSummary
            ? serializeDriftSummary(input.driftSummary)
            : Prisma.DbNull,
        // Only set on a terminal move; a non-terminal move (e.g. into AWAITING_CONFLICT, or back
        // to RUNNING on resolve) never touches progress/finishedAt.
        ...(isTerminal ? { progress: 100, finishedAt: now } : {}),
      },
    });

    if (updated.count === 0) {
      const existing = await this.prisma.gitOperation.findUnique({
        where: { id: operationId.value },
        select: { state: true },
      });
      return { success: false, error: new IllegalGitOperationTransitionError(existing?.state ?? null, toState) };
    }

    const record = await this.prisma.gitOperation.findUniqueOrThrow({ where: { id: operationId.value } });
    return { success: true, value: toDomainGitOperation(record) };
  }

  /**
   * Runs `action` only if the project has no active operation. See the class docs for the full
   * design: an async, queue-claimed caller (`excludeOperationId` given) already holds the project's
   * one active `GitOperation` row, so the partial-unique index alone guarantees single-flight and
   * `action` runs holding nothing; every other (synchronous) caller runs `action` while holding the
   * project's guard lease, which locks no row `action` may write and holds no transaction open.
   */
  async withGuard<T>(
    projectId: ProjectId,
    action: () => Promise<T>,
    options: GitGuardOptions,
  ): Promise<Result<T, GitOperationInProgressError>> {
    if (options.excludeOperationId) {
      // The caller already holds this project's one-and-only active operation row (claimed into
      // RUNNING by claimNextQueued before withGuard is ever called), and the
      // GitOperation_one_active_per_project partial-unique index guarantees no other active row can
      // exist alongside it — single-flight is already established at the DB level, and every
      // synchronous guard is refused by the active-operation check while that row is active.
      return { success: true, value: await action() };
    }

    const outcome = await this.guardLock.runExclusive(projectId.value, options.purpose, async (): Promise<GuardedRun<T>> => {
      const active = await this.prisma.gitOperation.findFirst({
        where: { projectId: projectId.value, state: { in: [...ACTIVE_GIT_OPERATION_STATES] } },
        select: { id: true },
      });
      if (active) return { ran: false };
      return { ran: true, value: await action() };
    });
    if (!outcome.acquired || !outcome.value.ran) {
      return { success: false, error: new GitOperationInProgressError() };
    }
    return { success: true, value: outcome.value.value };
  }

  /**
   * Reads the project's guard lease: held by a worker for `purpose` while it is unexpired, names a
   * worker identity and records that purpose. An expired lease is a holder that crashed, not one still
   * at work.
   *
   * @param projectId - The project whose lease is read.
   * @param purpose - The change the caller asks about.
   * @returns True while an unexpired lease names a git-worker identity and `purpose`.
   * @throws {Error} When the database cannot be read.
   */
  async isGuardedByWorkerFor(projectId: ProjectId, purpose: GitGuardPurpose): Promise<boolean> {
    const lease = await this.prisma.gitProjectLock.findFirst({
      where: { projectId: projectId.value, expiresAt: { gt: new Date() }, workerId: { not: null }, purpose },
      select: { projectId: true },
    });
    return lease !== null;
  }

  /** Finds the project's current active (QUEUED/RUNNING/AWAITING_CONFLICT) operation, or null. */
  async findActiveOperation(projectId: ProjectId): Promise<GitOperation | null> {
    const record = await this.prisma.gitOperation.findFirst({
      where: { projectId: projectId.value, state: { in: [...ACTIVE_GIT_OPERATION_STATES] } },
    });
    return record ? toDomainGitOperation(record) : null;
  }

  /** Reads back a single operation by id, in whatever state it currently holds, or null if none exists. */
  async findById(operationId: GitOperationId): Promise<GitOperation | null> {
    const record = await this.prisma.gitOperation.findUnique({ where: { id: operationId.value } });
    return record ? toDomainGitOperation(record) : null;
  }

  /** Reads back the most recently created operation of `kind` for a project, or null. */
  async findMostRecentByKind(projectId: ProjectId, kind: GitOperationKind): Promise<GitOperation | null> {
    const record = await this.prisma.gitOperation.findFirst({
      where: { projectId: projectId.value, kind },
      orderBy: RECENT_FIRST_ORDER,
    });
    return record ? toDomainGitOperation(record) : null;
  }

  /** Reads back the most recently created operation whose kind is any of `kinds` for a project, or null. */
  async findMostRecentByKinds(
    projectId: ProjectId,
    kinds: readonly GitOperationKind[],
  ): Promise<GitOperation | null> {
    const record = await this.prisma.gitOperation.findFirst({
      where: { projectId: projectId.value, kind: { in: [...kinds] } },
      orderBy: RECENT_FIRST_ORDER,
    });
    return record ? toDomainGitOperation(record) : null;
  }

  /** Reads back a project's most-recent operations whose kind is any of `kinds`, newest first, capped at `limit`. */
  async findRecentByKinds(
    projectId: ProjectId,
    kinds: readonly GitOperationKind[],
    limit: number,
  ): Promise<GitOperation[]> {
    const records = await this.prisma.gitOperation.findMany({
      where: { projectId: projectId.value, kind: { in: [...kinds] } },
      orderBy: RECENT_FIRST_ORDER,
      take: limit,
    });
    return records.map(toDomainGitOperation);
  }

  /** Records an unresolved conflict, or re-opens the one the operation already has for the path. */
  async createConflict(input: CreateGitConflictInput): Promise<GitConflict> {
    const recorded = await this.prisma.gitConflict.findFirst({
      where: { operationId: input.operationId.value, path: input.path },
      select: { id: true },
    });
    if (recorded) {
      const reopened = await this.prisma.gitConflict.update({
        where: { id: recorded.id },
        data: { isBinary: input.isBinary ?? false, resolved: false, resolution: null },
      });
      return toDomainGitConflict(reopened);
    }
    const record = await this.prisma.gitConflict.create({
      data: {
        operationId: input.operationId.value,
        path: input.path,
        isBinary: input.isBinary ?? false,
      },
    });
    return toDomainGitConflict(record);
  }

  /** Lists every conflict recorded for an operation, oldest first. */
  async listConflicts(operationId: GitOperationId): Promise<GitConflict[]> {
    const records = await this.prisma.gitConflict.findMany({
      where: { operationId: operationId.value },
      orderBy: { createdAt: 'asc' },
    });
    return records.map(toDomainGitConflict);
  }

  /** Reads back a single conflict by id, or null if it does not exist. */
  async getConflict(conflictId: GitConflictId): Promise<GitConflict | null> {
    const record = await this.prisma.gitConflict.findUnique({ where: { id: conflictId.value } });
    return record ? toDomainGitConflict(record) : null;
  }

  /** Removes every conflict recorded for an operation. */
  async clearConflicts(operationId: GitOperationId): Promise<void> {
    await this.prisma.gitConflict.deleteMany({ where: { operationId: operationId.value } });
  }

  /**
   * Sets `resolved = true` and `resolution` on the conflict recorded for `(operationId, path)`
   * using the existing `resolved`/`resolution` columns — no schema change. There is no unique
   * constraint on `(operationId, path)`, so this uses a conditional `updateMany` (race-safe
   * against a concurrent resolve of the same path — the second call still finds and updates the
   * now-resolved row, satisfying this method's documented idempotence) followed by a read-back.
   */
  async resolveConflict(
    operationId: GitOperationId,
    path: string,
    resolution: ConflictResolution,
  ): Promise<Result<GitConflict, GitConflictNotFoundError>> {
    const updated = await this.prisma.gitConflict.updateMany({
      where: { operationId: operationId.value, path },
      data: { resolved: true, resolution },
    });
    if (updated.count === 0) {
      return { success: false, error: new GitConflictNotFoundError(path) };
    }

    const record = await this.prisma.gitConflict.findFirstOrThrow({
      where: { operationId: operationId.value, path },
    });
    return { success: true, value: toDomainGitConflict(record) };
  }
}

/** Every `GitOperationState`, active and terminal — the full domain of `GIT_OPERATION_LEGAL_TRANSITIONS`'s keys. */
const ALL_GIT_OPERATION_STATES: readonly GitOperationState[] = [
  ...ACTIVE_GIT_OPERATION_STATES,
  ...TERMINAL_GIT_OPERATION_STATES,
];

/**
 * The newest-first ordering every "most recent" read (`findMostRecentByKind`/`findMostRecentByKinds`/
 * `findRecentByKinds`) uses. `createdAt desc` alone leaves same-millisecond ties resolved by whatever
 * order Postgres happens to return, which makes the undo keep-selection (whichever op the sweeper /
 * undo picks as "the most recent") NONDETERMINISTIC across otherwise-identical rows. `id desc` is a
 * STABLE secondary sort that fixes one winner per tie, so production keep-selection is deterministic
 * and matches the in-memory fakes' own deterministic newest-first contract (they break a same-time
 * tie by `id` descending too, NOT by insertion order — the same `createdAt desc, id desc` contract
 * both sides now implement). `id` is the row's UUID primary key — always present, always unique.
 */
const RECENT_FIRST_ORDER: Prisma.GitOperationOrderByWithRelationInput[] = [{ createdAt: 'desc' }, { id: 'desc' }];

/** Every `GitOperationState` from which `GIT_OPERATION_LEGAL_TRANSITIONS` allows a legal move to `toState`. */
function legalSourceStatesFor(toState: GitOperationTransitionTarget): GitOperationState[] {
  return ALL_GIT_OPERATION_STATES.filter((fromState) => GIT_OPERATION_LEGAL_TRANSITIONS[fromState].includes(toState));
}

/** True when `error` is a Postgres unique-constraint violation surfaced by Prisma as P2002 — what a concurrent `enqueue` racing the `GitOperation_one_active_per_project` partial-unique index fails with. */
function isUniqueConstraintViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/**
 * The on-disk envelope for a persisted drift summary. The `version` discriminator is the single
 * lever for evolving this JSON shape: {@link parseDriftSummary} accepts only versions it understands
 * and falls back to `null` for anything else, so an old row written under a prior shape degrades to
 * "no summary" rather than crashing a read. Bump the version and teach the parser a new branch to
 * change the shape; no data migration of the `Json?` column is required.
 */
const DRIFT_SUMMARY_VERSION = 1;

/** Stamps a domain {@link GitDriftSummary} into the versioned JSON envelope stored on the row. */
function serializeDriftSummary(summary: GitDriftSummary): Prisma.InputJsonValue {
  return {
    version: DRIFT_SUMMARY_VERSION,
    total: summary.total,
    droppedCount: summary.droppedCount,
    anomalies: summary.anomalies.map((anomaly) => ({
      path: anomaly.path,
      kind: anomaly.kind,
      applied: anomaly.applied,
    })),
  };
}

/**
 * Tolerantly parses the stored JSON back into a {@link GitDriftSummary}. Returns `null` for a null
 * column, an unrecognized `version`, or any structural mismatch — never throws — so a shape change
 * (or a hand-edited row) can only ever hide the summary, not break the operation read.
 */
function parseDriftSummary(value: Prisma.JsonValue | null): GitDriftSummary | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const total = value.total;
  const droppedCount = value.droppedCount;
  if (value.version !== DRIFT_SUMMARY_VERSION) return null;
  if (typeof total !== 'number' || typeof droppedCount !== 'number') return null;
  const rawAnomalies = value.anomalies;
  if (!Array.isArray(rawAnomalies)) return null;

  const anomalies: GitDriftAnomaly[] = [];
  for (const entry of rawAnomalies) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const path = entry.path;
    const kind = entry.kind;
    const applied = entry.applied;
    if (typeof path !== 'string' || typeof kind !== 'string' || typeof applied !== 'boolean') return null;
    anomalies.push({ path, kind, applied });
  }

  return { total, droppedCount, anomalies };
}

function toDomainGitOperation(record: GitOperationRow): GitOperation {
  return new GitOperation(
    GitOperationId.create(record.id),
    ProjectId.create(record.projectId),
    record.kind,
    record.state,
    UserId.create(record.triggeredByUserId),
    record.branch,
    record.progress,
    record.heartbeatAt,
    record.errorCode,
    record.startedAt,
    record.finishedAt,
    record.createdAt,
    parseDriftSummary(record.driftSummary),
    record.claimId,
    record.expectedCommits ?? [],
  );
}

function toDomainGitConflict(record: GitConflictRow): GitConflict {
  return new GitConflict(
    GitConflictId.create(record.id),
    GitOperationId.create(record.operationId),
    record.path,
    record.isBinary,
    record.resolved,
    toConflictResolution(record.resolution),
    record.createdAt,
  );
}

/**
 * `GitConflict.resolution` is a plain `String?` column (data-model.md notes it as `'ours' |
 * 'theirs' | 'merged'` by convention, not a DB enum), so Prisma's generated type is `string | null`.
 * This validates it into the domain's `ConflictResolution` union rather than asserting it — an
 * unrecognized value (there should never be one; nothing outside `ResolveConflicts`, not part of
 * this task, ever writes this column) reads back as unresolved rather than propagating a bad cast.
 */
function toConflictResolution(value: string | null): ConflictResolution | null {
  return value === 'ours' || value === 'theirs' || value === 'merged' ? value : null;
}
