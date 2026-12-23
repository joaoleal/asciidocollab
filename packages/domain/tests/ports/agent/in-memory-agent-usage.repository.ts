import { AgentGrantId } from '../../../src/value-objects/ids/agent-grant-id';
import { AgentUsageConsumption, AgentUsageRepository } from '../../../src/ports/agent/agent-usage.repository';

/**
 * In-memory `AgentUsageRepository`, keyed by grant id and day. `consume` reads and writes without an
 * `await` in between, so on one event loop it is the atomic check-and-increment the port requires.
 */
export class InMemoryAgentUsageRepository implements AgentUsageRepository {
  private readonly counts = new Map<string, number>();

  async consume(grantId: AgentGrantId, day: string, limit: number): Promise<AgentUsageConsumption> {
    const key = `${grantId.value}::${day}`;
    const used = this.counts.get(key) ?? 0;
    if (used >= limit) return { consumed: false, used };
    this.counts.set(key, used + 1);
    return { consumed: true, used: used + 1 };
  }

  async release(grantId: AgentGrantId, day: string): Promise<void> {
    const key = `${grantId.value}::${day}`;
    const used = this.counts.get(key) ?? 0;
    if (used > 0) this.counts.set(key, used - 1);
  }

  async usedOn(grantId: AgentGrantId, day: string): Promise<number> {
    return this.counts.get(`${grantId.value}::${day}`) ?? 0;
  }
}
