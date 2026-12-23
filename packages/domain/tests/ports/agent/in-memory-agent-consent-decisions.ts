import type { AgentConsentDecisions } from '../../../src/ports/agent/agent-consent-decisions';

/**
 * Decided consent requests in memory, keyed by the digest of their id. Atomic within one process, which
 * is all a fake can be; the port's contract asks every real adapter to share its memory across processes.
 */
export class InMemoryAgentConsentDecisions implements AgentConsentDecisions {
  private readonly decided = new Map<string, Date>();

  /** @inheritdoc */
  async decideOnce(requestKey: string, expiresAt: Date): Promise<boolean> {
    if (this.decided.has(requestKey)) return false;
    this.decided.set(requestKey, new Date(expiresAt));
    return true;
  }

  /** @inheritdoc */
  async expireBefore(at: Date): Promise<number> {
    let forgotten = 0;
    for (const [key, expiresAt] of this.decided) {
      if (expiresAt.getTime() <= at.getTime()) {
        this.decided.delete(key);
        forgotten += 1;
      }
    }
    return forgotten;
  }
}
