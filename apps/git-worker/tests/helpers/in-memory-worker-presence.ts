import type { WorkerPresence, WorkerPresenceRecord } from '../../src/worker-identity.js';

/** The `GitWorker` rows, kept the way `PrismaGitWorkerPresence` keeps them, on a clock the test moves. */
export class InMemoryWorkerPresence implements WorkerPresence {
  readonly records = new Map<string, WorkerPresenceRecord>();
  /** Runs on every read, so a test can act as another process between two of them. */
  onRead: () => void = () => {};

  /**
   * @param clock - Reads the time heartbeats are stamped with, in epoch milliseconds.
   */
  constructor(private readonly clock: () => number = Date.now) {}

  async read(workerId: string): Promise<WorkerPresenceRecord | null> {
    this.onRead();
    return this.records.get(workerId) ?? null;
  }

  async take(workerId: string, instanceId: string, seen: WorkerPresenceRecord | null): Promise<boolean> {
    const current = this.records.get(workerId) ?? null;
    const same =
      current === null || seen === null
        ? current === seen
        : current.instanceId === seen.instanceId && current.heartbeatAt.getTime() === seen.heartbeatAt.getTime();
    if (!same) return false;
    this.records.set(workerId, { instanceId, heartbeatAt: new Date(this.clock()) });
    return true;
  }

  async beat(workerId: string, instanceId: string): Promise<boolean> {
    if (this.records.get(workerId)?.instanceId !== instanceId) return false;
    this.records.set(workerId, { instanceId, heartbeatAt: new Date(this.clock()) });
    return true;
  }

  async leave(workerId: string, instanceId: string): Promise<void> {
    if (this.records.get(workerId)?.instanceId === instanceId) this.records.delete(workerId);
  }

  /**
   * Acts as another process renewing an identity.
   *
   * @param workerId - The identity.
   * @param instanceId - The other process.
   */
  renewAsOther(workerId: string, instanceId: string): void {
    this.records.set(workerId, { instanceId, heartbeatAt: new Date(this.clock()) });
  }
}
