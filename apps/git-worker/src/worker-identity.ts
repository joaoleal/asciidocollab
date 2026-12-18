import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';

/** The process that last ran under a worker identity. */
export interface WorkerPresenceRecord {
  /** Random per process start. */
  readonly instanceId: string;
  /** When that process last said it was alive. */
  readonly heartbeatAt: Date;
}

/** Where a worker records that it runs under its identity (`PrismaGitWorkerPresence`). */
export interface WorkerPresence {
  /**
   * Reads who last ran under an identity.
   *
   * @param workerId - The identity.
   * @returns The recorded process, or null when none is.
   */
  read(workerId: string): Promise<WorkerPresenceRecord | null>;
  /**
   * Takes an identity if its record is still exactly `seen`.
   *
   * @param workerId - The identity.
   * @param instanceId - The process taking it.
   * @param seen - The record as last read, or null when there was none.
   * @returns Whether it was taken; false when somebody changed the record meanwhile.
   */
  take(workerId: string, instanceId: string, seen: WorkerPresenceRecord | null): Promise<boolean>;
  /**
   * Says that the process is still alive under its identity.
   *
   * @param workerId - The identity.
   * @param instanceId - The process.
   * @returns False once the identity is not this process's any more.
   */
  beat(workerId: string, instanceId: string): Promise<boolean>;
  /**
   * Gives the identity up on a clean shutdown.
   *
   * @param workerId - The identity.
   * @param instanceId - The process giving it up.
   * @returns Once it is given up.
   */
  leave(workerId: string, instanceId: string): Promise<void>;
}

/**
 * Raised at startup when another process evidently runs under the same identity. Starting anyway would
 * let two processes resume each other's operations, which is exactly what identities exist to prevent.
 */
export class WorkerIdentityInUseError extends Error {
  /**
   * @param workerId - The identity that is taken.
   */
  constructor(workerId: string) {
    super(
      `Another git worker is running as "${workerId}" (ASCIIDOCOLLAB_GIT_WORKER_ID): its heartbeat is still moving. ` +
        'Every worker process that runs at the same time needs its own identity; this one stops.',
    );
    this.name = 'WorkerIdentityInUseError';
  }
}

/** What {@link holdWorkerIdentity} needs. */
export interface WorkerIdentityOptions {
  /** The identity to run under. */
  readonly workerId: string;
  /** Where the identity's holder is recorded. */
  readonly presence: WorkerPresence;
  /**
   * How long a process that stopped renewing the identity still counts as alive: the time after which
   * its operations count as stale too.
   */
  readonly aliveWindowMs: number;
  /** How often the identity is renewed; well below {@link aliveWindowMs}. */
  readonly beatIntervalMs: number;
  /** Receives the startup and loss messages. */
  readonly logger: Logger;
  /**
   * Called once the identity turns out to be another process's after all. The process must stop at once:
   * that one resumes its operations.
   */
  readonly onLost: () => void;
  /** Reads the current time in epoch milliseconds; overridden only by tests. */
  readonly now?: () => number;
  /**
   * Waits; overridden only by tests.
   *
   * @param ms - How long to wait, in milliseconds.
   */
  readonly sleep?: (ms: number) => Promise<void>;
}

/** An identity this process runs under. */
export interface HeldWorkerIdentity {
  /** This process's random id under it. */
  readonly instanceId: string;
  /**
   * Stops renewing it and gives it up, so the next process under it starts at once.
   *
   * @returns Once it is given up.
   */
  leave(): Promise<void>;
}

/** Whether two reads show the same process with the same last heartbeat, i.e. nobody renewed it between them. */
function unchanged(a: WorkerPresenceRecord, b: WorkerPresenceRecord): boolean {
  return a.instanceId === b.instanceId && a.heartbeatAt.getTime() === b.heartbeatAt.getTime();
}

/**
 * Takes this worker's identity before it claims anything, and keeps it while it runs.
 *
 * The identity's previous process stopped cleanly when it left no record; it is taken at once then. A
 * record renewed within the alive window may be a process that crashed a moment ago, or one that still
 * runs: the record is watched for that long, and any renewal in the meantime means another live process
 * has the identity, so this one refuses to start. While it runs, a renewal that finds the identity
 * taken calls `onLost`.
 *
 * @param options - The identity, where it is recorded and the timings.
 * @returns The held identity.
 * @throws {WorkerIdentityInUseError} When another process evidently runs under the identity.
 */
export async function holdWorkerIdentity(options: WorkerIdentityOptions): Promise<HeldWorkerIdentity> {
  const { workerId, presence, aliveWindowMs, beatIntervalMs, logger } = options;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const instanceId = randomUUID();

  let seen = await presence.read(workerId);
  if (seen !== null && now() - seen.heartbeatAt.getTime() < aliveWindowMs) {
    logger.warn(
      { workerId, aliveWindowMs },
      'git-worker: another process ran under this identity until recently; waiting to see whether it still runs',
    );
    const watchUntil = now() + aliveWindowMs;
    while (seen !== null && now() < watchUntil) {
      await sleep(Math.min(beatIntervalMs, watchUntil - now()));
      const current: WorkerPresenceRecord | null = await presence.read(workerId);
      if (current !== null && !unchanged(current, seen)) throw new WorkerIdentityInUseError(workerId);
      seen = current;
    }
  }
  if (!(await presence.take(workerId, instanceId, seen))) throw new WorkerIdentityInUseError(workerId);
  logger.info({ workerId }, 'git-worker: running under its identity');

  let lost = false;
  const timer = setInterval(() => {
    presence.beat(workerId, instanceId).then(
      (held) => {
        if (held || lost) return;
        lost = true;
        clearInterval(timer);
        logger.fatal(
          { workerId },
          'git-worker: another process has taken over this identity, or it was released; stopping at once',
        );
        options.onLost();
      },
      (error: unknown) => logger.warn({ err: error, workerId }, 'git-worker: could not renew the worker identity'),
    );
  }, beatIntervalMs);

  return {
    instanceId,
    async leave() {
      clearInterval(timer);
      if (!lost) await presence.leave(workerId, instanceId);
    },
  };
}
