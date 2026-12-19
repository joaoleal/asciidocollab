import { randomUUID } from 'crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import type { GitOperationKind } from '@asciidocollab/domain';

/** The process that last ran under a worker identity, as its `GitWorker` row records it. */
export interface GitWorkerPresenceRecord {
  /** Random per process start, so two processes under one identity can tell each other apart. */
  readonly instanceId: string;
  /** When that process last said it was alive, by its own clock. */
  readonly heartbeatAt: Date;
}

/** A running operation that a worker identity holds, as the release command lists it. */
export interface HeldGitOperation {
  /** The operation's id. */
  readonly id: string;
  /** The project it belongs to. */
  readonly projectId: string;
  /** What it does. */
  readonly kind: GitOperationKind;
  /** When its worker last renewed it, or null if it never did. */
  readonly heartbeatAt: Date | null;
}

/** A project guard lease (`GitProjectLock`) that a worker identity holds, as the release command lists it. */
export interface HeldGitProjectLease {
  /** The project it keeps every other worker and the API out of. */
  readonly projectId: string;
  /** When it runs out; past that, only the same identity takes it over. */
  readonly expiresAt: Date;
}

/** What a worker identity leaves behind: its presence, if any, the operations and the project leases it holds. */
export interface GitWorkerHoldings {
  /** The process that last ran under the identity, or null when none is recorded. */
  readonly presence: GitWorkerPresenceRecord | null;
  /** Its `RUNNING` operations, which no other identity resumes. */
  readonly operations: readonly HeldGitOperation[];
  /** Its project guard leases, which no other identity takes over. */
  readonly projectLeases: readonly HeldGitProjectLease[];
}

/** What {@link PrismaGitWorkerPresence.release} did. */
export type GitWorkerReleaseOutcome =
  | { readonly released: true; readonly operationIds: readonly string[]; readonly leaseProjectIds: readonly string[] }
  | { readonly released: false; readonly lastHeartbeatAt: Date };

/**
 * The `GitWorker` rows: which process runs under each git-worker identity, and whether it still does.
 *
 * A stale `RUNNING` operation is only resumed by the identity that claimed it (see
 * `PrismaGitOperationRepository.claimNextQueued`), which is safe only while one identity never runs in
 * two processes at once. A worker therefore takes its identity's row at startup, only from a process
 * that has stopped renewing it, renews it while it runs, and deletes it on a clean shutdown. Every
 * write is conditional on the `instanceId` the caller knows, so a process never renews or deletes a
 * row another one has taken since. Times are the application clock, as the operation heartbeat's are.
 */
export class PrismaGitWorkerPresence {
  /**
   * @param prisma - The Prisma client the `GitWorker` and `GitOperation` rows are read and written through.
   */
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * Reads who last ran under an identity.
   *
   * @param workerId - The identity.
   * @returns The recorded process, or null when none is recorded.
   */
  async read(workerId: string): Promise<GitWorkerPresenceRecord | null> {
    return this.prisma.gitWorker.findUnique({ where: { id: workerId }, select: { instanceId: true, heartbeatAt: true } });
  }

  /**
   * Takes an identity for a new process, but only if its row is still exactly what the caller saw:
   * absent, or the same process with the same last heartbeat.
   *
   * @param workerId - The identity.
   * @param instanceId - The new process.
   * @param seen - The row as the caller last read it, or null when there was none.
   * @returns Whether the identity is the new process's now. False when somebody else changed the row
   *   in the meantime, which means another process is alive under it.
   * @throws {Prisma.PrismaClientKnownRequestError} When the database refuses for another reason.
   */
  async take(workerId: string, instanceId: string, seen: GitWorkerPresenceRecord | null): Promise<boolean> {
    const heartbeatAt = new Date();
    if (seen === null) {
      try {
        await this.prisma.gitWorker.create({ data: { id: workerId, instanceId, heartbeatAt } });
        return true;
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return false;
        throw error;
      }
    }
    const taken = await this.prisma.gitWorker.updateMany({
      where: { id: workerId, instanceId: seen.instanceId, heartbeatAt: seen.heartbeatAt },
      data: { instanceId, heartbeatAt },
    });
    return taken.count > 0;
  }

  /**
   * Says that a process is still alive under its identity.
   *
   * @param workerId - The identity.
   * @param instanceId - The process.
   * @returns False when the identity is no longer this process's: another one took it, or an operator
   *   released it. That process must stop.
   */
  async beat(workerId: string, instanceId: string): Promise<boolean> {
    const beaten = await this.prisma.gitWorker.updateMany({
      where: { id: workerId, instanceId },
      data: { heartbeatAt: new Date() },
    });
    return beaten.count > 0;
  }

  /**
   * Gives an identity up on a clean shutdown, so the next process under it can start at once.
   *
   * @param workerId - The identity.
   * @param instanceId - The process giving it up; a row another process holds is left alone.
   * @returns Once the row is gone.
   */
  async leave(workerId: string, instanceId: string): Promise<void> {
    await this.prisma.gitWorker.deleteMany({ where: { id: workerId, instanceId } });
  }

  /**
   * Lists what an identity holds, for an operator deciding whether to release it.
   *
   * @param workerId - The identity.
   * @returns Its recorded process, its running operations, oldest first, and its project guard leases.
   */
  async holdings(workerId: string): Promise<GitWorkerHoldings> {
    const [presence, operations, projectLeases] = await Promise.all([
      this.read(workerId),
      this.prisma.gitOperation.findMany({
        where: { workerId, state: 'RUNNING' },
        select: { id: true, projectId: true, kind: true, heartbeatAt: true },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.gitProjectLock.findMany({
        where: { workerId },
        select: { projectId: true, expiresAt: true },
        orderBy: { createdAt: 'asc' },
      }),
    ]);
    return { presence, operations, projectLeases };
  }

  /**
   * Releases an identity that will not come back: forgets its process, hands its running operations
   * to whichever worker claims them next and deletes its project guard leases, so the next guarded
   * action or enqueue takes the project. Only for an identity whose process has stopped for good,
   * which the database can not tell, so the operator confirms it; refused while the process evidently
   * still runs. Each operation gets a new claim, so should the old process resume all the same, it
   * stops at its next heartbeat; a lease it held is gone, so it can renew none.
   *
   * @param workerId - The identity.
   * @param aliveSince - A heartbeat at or after this time counts as a process that is still running.
   * @returns The released operations and leased projects, or the refusal with the last heartbeat.
   */
  async release(workerId: string, aliveSince: Date): Promise<GitWorkerReleaseOutcome> {
    return this.prisma.$transaction(async (transaction) => {
      const presence = await transaction.gitWorker.findUnique({ where: { id: workerId } });
      if (presence !== null && presence.heartbeatAt >= aliveSince) {
        return { released: false, lastHeartbeatAt: presence.heartbeatAt };
      }
      if (presence !== null) {
        const forgotten = await transaction.gitWorker.deleteMany({
          where: { id: workerId, instanceId: presence.instanceId, heartbeatAt: presence.heartbeatAt },
        });
        // It said it was alive while this looked: it is not stopped.
        if (forgotten.count === 0) return { released: false, lastHeartbeatAt: new Date() };
      }
      const held = await transaction.gitOperation.findMany({
        where: { workerId, state: 'RUNNING' },
        select: { id: true },
      });
      const operationIds = held.map(({ id }) => id);
      await transaction.gitOperation.updateMany({
        where: { id: { in: operationIds }, workerId, state: 'RUNNING' },
        data: { workerId: null, heartbeatAt: null, claimId: randomUUID() },
      });
      const leases = await transaction.gitProjectLock.findMany({ where: { workerId }, select: { projectId: true } });
      const leaseProjectIds = leases.map(({ projectId }) => projectId);
      await transaction.gitProjectLock.deleteMany({ where: { projectId: { in: leaseProjectIds }, workerId } });
      return { released: true, operationIds, leaseProjectIds };
    });
  }
}
