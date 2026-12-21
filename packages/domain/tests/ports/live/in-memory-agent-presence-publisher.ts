import type { AgentPresenceEntry, AgentPresencePublisher } from '../../../src/ports/live/agent-presence-publisher';

/** Agent presence in a `Map` keyed by session, for domain tests. */
export class InMemoryAgentPresencePublisher implements AgentPresencePublisher {
  private readonly shown = new Map<string, AgentPresenceEntry>();

  async publish(entry: AgentPresenceEntry): Promise<void> {
    this.shown.set(entry.sessionId, entry);
  }

  async clear(sessionId: string): Promise<void> {
    this.shown.delete(sessionId);
  }

  async entries(): Promise<readonly AgentPresenceEntry[]> {
    return [...this.shown.values()];
  }
}
