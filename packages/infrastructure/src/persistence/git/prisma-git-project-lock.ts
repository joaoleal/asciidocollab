import { randomUUID } from 'crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { ProjectNotFoundError } from '@asciidocollab/domain';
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
}

/** What {@link PrismaGitProjectLock.runExclusive} reports: whether the lease was won, and if so the work's value. */
export type GitProjectLockOutcome<T> = { acquired: true; value: T } | { acquired: false };

/**
 * The per-project lease behind `PrismaGitOperationRepository`'s single-flight guard: one
 * `GitProjectLock` row per project, keyed by its primary key, held by at most one holder at a time.
 *
 * Built only from the typed Prisma client — no raw SQL, no advisory lock, no row lock — and
 * without holding a database transaction while the work runs:
 *
 * - **Acquire** is a plain insert; the primary key makes a second concurrent insert fail (P2002),
 *   whichever process or connection it comes from. If the row exists but its `expiresAt` has
 *   passed, its holder is presumed dead and the lease is taken over by a conditional `updateMany`
 *   (`WHERE projectId = … AND expiresAt < now`). Two contenders racing for the same expired lease
 *   cannot both win: Postgres re-evaluates the `WHERE` of the second update against the first's
 *   committed row, which no longer matches.
 * - **Renew** runs on a timer while the work is in flight, pushing `expiresAt` out — conditional on
 *   `holderId`, so a holder that was presumed dead and taken over never extends its successor's lease.
 * - **Release** deletes the row, conditional on `holderId` for the same reason.
 *
 * Every statement commits on its own, so the lease never pins a pooled connection and locks nothing
 * the work itself may write: the work cannot wait on its own lease. A holder that crashes keeps its
 * project blocked for at most one `leaseTtlMs`. The one way two holders can overlap is a live holder
 * that fails to renew for a whole lease lifetime (a database outage, a stalled process), which is why
 * the lifetime is several renewal periods long, and why a holder that changes files makes sure of its
 * lease as it goes (see {@link GitProjectLockOptions.whileHeld}). Expiry compares against the application clock, as the
 * worker's heartbeat does; hosts sharing the database are expected to keep their clocks in sync.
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

  /**
   * Runs `work` while holding the project's lease, or refuses at once — never waits — when another
   * live holder has it.
   *
   * @param projectId - The project whose lease to take.
   * @param work - What to do while the lease is held. Its own rejection propagates unchanged, after
   *   the lease has been released.
   * @returns `{ acquired: true, value }` with `work`'s result, or `{ acquired: false }` when the lease
   *   is held by someone else (`work` is then never called).
   * @throws {ProjectNotFoundError} When the project does not exist (any more).
   * @throws {Prisma.PrismaClientKnownRequestError} When acquiring the lease fails for another reason,
   *   for example an unreachable database.
   */
  async runExclusive<T>(projectId: string, work: () => Promise<T>): Promise<GitProjectLockOutcome<T>> {
    const holderId = randomUUID();
    if (!(await this.tryAcquire(projectId, holderId))) return { acquired: false };

    const renewal = setInterval(() => {
      this.renew(projectId, holderId).catch(ignoreLeaseUpkeepFailure);
    }, this.options.renewEveryMs);
    renewal.unref();
    try {
      const { whileHeld } = this.options;
      const value = await (whileHeld === undefined ? work() : whileHeld(() => this.renew(projectId, holderId), work));
      return { acquired: true, value };
    } finally {
      clearInterval(renewal);
      await this.release(projectId, holderId).catch(ignoreLeaseUpkeepFailure);
    }
  }

  private async tryAcquire(projectId: string, holderId: string): Promise<boolean> {
    const now = Date.now();
    const expiresAt = new Date(now + this.options.leaseTtlMs);
    try {
      await this.prisma.gitProjectLock.create({ data: { projectId, holderId, expiresAt } });
      return true;
    } catch (error) {
      if (isForeignKeyViolation(error)) throw new ProjectNotFoundError(projectId);
      if (!isPrimaryKeyConflict(error)) throw error;
    }
    const takenOver = await this.prisma.gitProjectLock.updateMany({
      where: { projectId, expiresAt: { lt: new Date(now) } },
      data: { holderId, expiresAt },
    });
    return takenOver.count === 1;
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
