import { randomUUID } from 'crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { ProjectNotFoundError, type GitGuardPurpose } from '@asciidocollab/domain';
import { isForeignKeyViolation } from './prisma-constraint-errors';

/**
 * Runs the work done under a lease. `isStillHeld` renews the lease and answers whether it is still the
 * caller's; it rejects when the database does not answer.
 */
export type RunWhileHeld = <T>(isStillHeld: () => Promise<boolean>, work: () => Promise<T>) => Promise<T>;

/** Lifetime and renewal cadence of a project guard lease. */
export interface GitProjectLockOptions {
  /**
   * How long a lease stays valid without renewal. It bounds how long a holder that crashed keeps
   * its project blocked, and must comfortably exceed `renewEveryMs` so a renewal or two delayed by
   * a busy event loop or a slow database cannot let a live holder's lease lapse.
   */
  leaseTtlMs: number;
  /** How often a holder pushes its lease's expiry out while its work is still running. */
  renewEveryMs: number;
  /**
   * Wraps the work of every holder, so that it can make sure of its lease before each thing it changes
   * and stop once the lease was taken over. Left out, the work simply runs.
   */
  whileHeld?: RunWhileHeld;
  /**
   * The git-worker identity (`ASCIIDOCOLLAB_GIT_WORKER_ID`) every lease taken here is recorded under.
   * Left out (the API), leases are recorded under none.
   */
  workerId?: string;
}

/** What {@link PrismaGitProjectLock.runExclusive} reports: whether the lease was won, and if so the work's value. */
export type GitProjectLockOutcome<T> = { acquired: true; value: T } | { acquired: false };

/** What {@link HeldProjectLock.writeWhileHeld} reports: the write's value, or that the lease was no longer held. */
export type FencedWriteOutcome<T> = { held: true; value: T } | { held: false };

/** The lease a running `work` holds, handed to it by {@link PrismaGitProjectLock.runExclusive}. */
export interface HeldProjectLock {
  /**
   * Runs database writes in one transaction that first renews this lease, so they commit only while
   * it is still the caller's. Unlike a confirmation before the write, this is a fence: the renewal
   * locks the lease row until the transaction ends, so nobody takes the lease over in between, and a
   * holder that was taken over while it stalled writes nothing.
   *
   * @param write - The writes, made through the transaction it is given and nothing else.
   * @returns `{ held: true, value }` with the write's result, or `{ held: false }` when the lease is
   *   somebody else's now (nothing was written).
   * @throws {Error} Whatever `write` rejects with; the transaction is rolled back.
   */
  writeWhileHeld<T>(write: (transaction: Prisma.TransactionClient) => Promise<T>): Promise<FencedWriteOutcome<T>>;
}

/**
 * The per-project lease behind `PrismaGitOperationRepository`'s single-flight guard: one
 * `GitProjectLock` row per project, keyed by its primary key, held by at most one holder at a time.
 *
 * Built only from the typed Prisma client — no raw SQL, no advisory lock, no row lock — and
 * without holding a database transaction while the work runs:
 *
 * - **Acquire** is a plain insert; the primary key makes a second concurrent insert fail (P2002),
 *   whichever process or connection it comes from. The row records the holder's git-worker identity,
 *   or none for the API, and what the lease is held for. If the row exists but its `expiresAt` has passed, the lease is taken over by
 *   a conditional `updateMany` (`WHERE projectId = … AND expiresAt < now AND workerId …`). Two
 *   contenders racing for the same expired lease cannot both win: Postgres re-evaluates the `WHERE`
 *   of the second update against the first's committed row, which no longer matches.
 * - **Who takes an expired lease over.** A git worker's lease, only the same identity, which is that
 *   worker restarted (one identity never runs in two processes, see `PrismaGitWorkerPresence`), and
 *   not while an action of this very process still holds it. Nobody else: a worker that looks dead
 *   may only be suspended, and a step it confirmed just before (a file write, a git process) would
 *   still land after it resumes, over its successor's work. An identity that will not come back is
 *   released by the operator (`PrismaGitWorkerPresence.release`), which deletes its leases. A lease the
 *   API holds (no identity) is taken over by anyone once it expired; the API writes its queued
 *   operation through {@link HeldProjectLock.writeWhileHeld}, so that write cannot land late.
 * - **Renew** runs on a timer while the work is in flight, pushing `expiresAt` out — conditional on
 *   `holderId`, so a holder that was presumed dead and taken over never extends its successor's lease.
 * - **Release** deletes the row, conditional on `holderId` for the same reason.
 *
 * Every statement commits on its own, so the lease never pins a pooled connection and locks nothing
 * the work itself may write: the work cannot wait on its own lease. An API holder that crashes keeps
 * its project blocked for at most one `leaseTtlMs`; a git worker's, until that worker is back or
 * released. Two holders overlap only where an expired API lease is taken over while the API process
 * holding it is merely stalled: its fenced insert is refused then, but what it writes otherwise (the
 * connection an initialize stores before queuing, the deletes of a disconnect) still lands. A worker
 * that changes files makes sure of its lease as it goes as well (see {@link GitProjectLockOptions.whileHeld}).
 * Expiry compares against the application clock, as the worker's heartbeat does; hosts sharing the
 * database are expected to keep their clocks in sync.
 */
export class PrismaGitProjectLock {
  /**
   * @param prisma - The Prisma client the lease rows are read and written through.
   * @param options - Lease lifetime and renewal cadence.
   */
  constructor(
    private readonly prisma: PrismaClient,
    private readonly options: GitProjectLockOptions,
  ) {}

  /** Projects whose lease an action of this instance holds right now. */
  private readonly heldHere = new Set<string>();

  /**
   * Runs `work` while holding the project's lease, or refuses at once — never waits — when another
   * live holder has it.
   *
   * @param projectId - The project whose lease to take.
   * @param purpose - What the lease is taken for, recorded on it so others can tell what its holder does.
   * @param work - What to do while the lease is held; it is given the lease, to fence its writes with.
   *   Its own rejection propagates unchanged, after the lease has been released.
   * @returns `{ acquired: true, value }` with `work`'s result, or `{ acquired: false }` when the lease
   *   is held by someone else (`work` is then never called).
   * @throws {ProjectNotFoundError} When the project does not exist (any more).
   * @throws {Prisma.PrismaClientKnownRequestError} When acquiring the lease fails for another reason,
   *   for example an unreachable database.
   */
  async runExclusive<T>(
    projectId: string,
    purpose: GitGuardPurpose,
    work: (lease: HeldProjectLock) => Promise<T>,
  ): Promise<GitProjectLockOutcome<T>> {
    // An action of this process still runs under the project's lease, even if its renewals did not get
    // through: it is alive, and whatever it already started would land after a takeover.
    if (this.heldHere.has(projectId)) return { acquired: false };
    const holderId = randomUUID();
    this.heldHere.add(projectId);
    let acquired = false;
    try {
      acquired = await this.tryAcquire(projectId, holderId, purpose);
    } finally {
      if (!acquired) this.heldHere.delete(projectId);
    }
    if (!acquired) return { acquired: false };

    const renewal = setInterval(() => {
      this.renew(projectId, holderId).catch(ignoreLeaseUpkeepFailure);
    }, this.options.renewEveryMs);
    renewal.unref();
    const lease: HeldProjectLock = {
      writeWhileHeld: (write) => this.writeWhileHeld(projectId, holderId, write),
    };
    try {
      const { whileHeld } = this.options;
      const run = () => work(lease);
      const value = await (whileHeld === undefined ? run() : whileHeld(() => this.renew(projectId, holderId), run));
      return { acquired: true, value };
    } finally {
      clearInterval(renewal);
      this.heldHere.delete(projectId);
      await this.release(projectId, holderId).catch(ignoreLeaseUpkeepFailure);
    }
  }

  private async tryAcquire(projectId: string, holderId: string, purpose: GitGuardPurpose): Promise<boolean> {
    const now = Date.now();
    const expiresAt = new Date(now + this.options.leaseTtlMs);
    const workerId = this.options.workerId ?? null;
    try {
      await this.prisma.gitProjectLock.create({ data: { projectId, holderId, workerId, purpose, expiresAt } });
      return true;
    } catch (error) {
      if (isForeignKeyViolation(error)) throw new ProjectNotFoundError(projectId);
      if (!isPrimaryKeyConflict(error)) throw error;
    }
    // Only a lease nobody's identity holds, or this identity's own (a run of this worker before it
    // restarted), is taken over; see the class docs.
    const takenOver = await this.prisma.gitProjectLock.updateMany({
      where: {
        projectId,
        expiresAt: { lt: new Date(now) },
        OR: workerId === null ? [{ workerId: null }] : [{ workerId: null }, { workerId }],
      },
      data: { holderId, workerId, purpose, expiresAt },
    });
    return takenOver.count === 1;
  }

  private async writeWhileHeld<T>(
    projectId: string,
    holderId: string,
    write: (transaction: Prisma.TransactionClient) => Promise<T>,
  ): Promise<FencedWriteOutcome<T>> {
    return this.prisma.$transaction(async (transaction): Promise<FencedWriteOutcome<T>> => {
      const renewed = await transaction.gitProjectLock.updateMany({
        where: { projectId, holderId },
        data: { expiresAt: new Date(Date.now() + this.options.leaseTtlMs) },
      });
      if (renewed.count === 0) return { held: false };
      return { held: true, value: await write(transaction) };
    });
  }

  private async renew(projectId: string, holderId: string): Promise<boolean> {
    const renewed = await this.prisma.gitProjectLock.updateMany({
      where: { projectId, holderId },
      data: { expiresAt: new Date(Date.now() + this.options.leaseTtlMs) },
    });
    return renewed.count > 0;
  }

  private async release(projectId: string, holderId: string): Promise<void> {
    await this.prisma.gitProjectLock.deleteMany({ where: { projectId, holderId } });
  }
}

/**
 * Swallows a failed renewal or release. Neither can be reported to anyone useful — a renewal runs on
 * a timer, and a release runs after the work already finished, where throwing would misreport work
 * that succeeded as failed — and neither leaves anything stuck: a lease that was not renewed or not
 * deleted simply expires after one lifetime and is taken over by the next contender.
 */
function ignoreLeaseUpkeepFailure(): void {}

/** True when `error` is the primary-key conflict a second insert of a held project's lease fails with. */
function isPrimaryKeyConflict(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}
