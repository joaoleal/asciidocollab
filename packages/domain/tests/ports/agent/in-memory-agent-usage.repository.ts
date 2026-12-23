import { AgentGrantId } from '../../../src/value-objects/ids/agent-grant-id';
import { AgentUsageConsumption, AgentUsageRepository } from '../../../src/ports/agent/agent-usage.repository';

/** One grant's day: writes counted, and those of them still running. */
interface UsageDay {
  readonly used: number;
  readonly inFlight: number;
}

/**
 * In-memory `AgentUsageRepository`, keyed by grant id and day. Every method reads and writes without an
 * `await` in between, so on one event loop each is the atomic step the port requires.
 */
export class InMemoryAgentUsageRepository implements AgentUsageRepository {
  private readonly days = new Map<string, UsageDay>();

  async consume(grantId: AgentGrantId, day: string, limit: number): Promise<AgentUsageConsumption> {
    return this.count(grantId, day, limit, 0);
  }

  async reserve(grantId: AgentGrantId, day: string, limit: number): Promise<AgentUsageConsumption> {
    return this.count(grantId, day, limit, 1);
  }

  async settle(grantId: AgentGrantId, day: string): Promise<void> {
    const current = this.read(grantId, day);
    if (current.inFlight > 0) this.days.set(this.key(grantId, day), { used: current.used, inFlight: current.inFlight - 1 });
  }

  async release(grantId: AgentGrantId, day: string): Promise<void> {
    const current = this.read(grantId, day);
    if (current.inFlight > 0 && current.used > 0) {
      this.days.set(this.key(grantId, day), { used: current.used - 1, inFlight: current.inFlight - 1 });
    }
  }

  async usedOn(grantId: AgentGrantId, day: string): Promise<number> {
    return this.read(grantId, day).used;
  }

  private count(grantId: AgentGrantId, day: string, limit: number, running: number): AgentUsageConsumption {
    const current = this.read(grantId, day);
    if (current.used >= limit) return { consumed: false, ...current };
    const next = { used: current.used + 1, inFlight: current.inFlight + running };
    this.days.set(this.key(grantId, day), next);
    return { consumed: true, ...next };
  }

  private read(grantId: AgentGrantId, day: string): UsageDay {
    return this.days.get(this.key(grantId, day)) ?? { used: 0, inFlight: 0 };
  }

  private key(grantId: AgentGrantId, day: string): string {
    return `${grantId.value}::${day}`;
  }
}
