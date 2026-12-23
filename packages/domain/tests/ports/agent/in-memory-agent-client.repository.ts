import { AgentClient } from '../../../src/entities/agent/agent-client';
import { AgentClientId } from '../../../src/value-objects/ids/agent-client-id';
import { AgentClientRepository } from '../../../src/ports/agent/agent-client.repository';

/** In-memory `AgentClientRepository`; entities are immutable, so storing the instance is safe. */
export class InMemoryAgentClientRepository implements AgentClientRepository {
  private readonly storage = new Map<string, AgentClient>();

  async save(client: AgentClient): Promise<void> {
    const taken = [...this.storage.values()].some((other) => other.clientId === client.clientId && !other.id.equals(client.id));
    if (taken) throw new Error(`Agent client id already taken: ${client.clientId}`);
    this.storage.set(client.id.value, client);
  }

  async change(id: AgentClientId, apply: (stored: AgentClient) => AgentClient): Promise<{ before: AgentClient; after: AgentClient } | null> {
    const before = this.storage.get(id.value);
    if (before === undefined) return null;
    const after = apply(before);
    this.storage.set(id.value, after);
    return { before, after };
  }

  async findById(id: AgentClientId): Promise<AgentClient | null> {
    return this.storage.get(id.value) ?? null;
  }

  async findByClientId(clientId: string): Promise<AgentClient | null> {
    return [...this.storage.values()].find((client) => client.clientId === clientId) ?? null;
  }

  async listAll(): Promise<AgentClient[]> {
    return [...this.storage.values()].toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }
}
