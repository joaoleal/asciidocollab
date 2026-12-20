import type { DpopReplayCache } from '../../../src/ports/agent/dpop-replay-cache';

/**
 * Accepted proofs in memory, keyed by thumbprint and id. Atomic within one process, which is all a
 * fake can be; the port's contract asks every real adapter to share its memory across processes.
 */
export class InMemoryDpopReplayCache implements DpopReplayCache {
  private readonly seen = new Map<string, Date>();

  /** @inheritdoc */
  async seenBefore(jti: string, jkt: string, expiresAt: Date): Promise<boolean> {
    const key = `${jkt} ${jti}`;
    if (this.seen.has(key)) return true;
    this.seen.set(key, new Date(expiresAt));
    return false;
  }

  /** @inheritdoc */
  async expireBefore(at: Date): Promise<number> {
    let forgotten = 0;
    for (const [key, expiresAt] of this.seen) {
      if (expiresAt.getTime() <= at.getTime()) {
        this.seen.delete(key);
        forgotten += 1;
      }
    }
    return forgotten;
  }

  /** @returns How many proofs are remembered. */
  size(): number {
    return this.seen.size;
  }
}
