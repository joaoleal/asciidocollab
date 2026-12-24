import { AgentClient } from '../../../src/entities/agent/agent-client';
import { AgentClientId } from '../../../src/value-objects/ids/agent-client-id';
import type { AgentClientRepository, ClientRequestLimits, ClientRequestOutcome } from '../../../src/ports/agent/agent-client.repository';

/** In-memory `AgentClientRepository`; entities are immutable, so storing the instance is safe. */
export class InMemoryAgentClientRepository implements AgentClientRepository {
  private readonly storage = new Map<string, AgentClient>();

  async save(client: AgentClient): Promise<void> {
    const taken = [...this.storage.values()].some((other) => other.clientId === client.clientId && !other.id.equals(client.id));
    if (taken) throw new Error(`Agent client id already taken: ${client.clientId}`);
    this.storage.set(client.id.value, client);
  }

  async add(client: AgentClient): Promise<boolean> {
    if ([...this.storage.values()].some((other) => other.clientId === client.clientId)) return false;
    this.storage.set(client.id.value, client);
    return true;
  }

  async addRequest(client: AgentClient, limits: ClientRequestLimits): Promise<ClientRequestOutcome> {
    const all = [...this.storage.values()];
    if (all.some((other) => other.clientId === client.clientId)) return 'exists';
    const waiting = all.filter((other) => other.state === 'PENDING' && other.createdVia === 'METADATA_DOCUMENT');
    const own = waiting.filter((other) => client.requestedByUserId?.equals(other.requestedByUserId) === true);
    if (own.length >= limits.perUser || waiting.length >= limits.inInstance) return 'limit';
    this.storage.set(client.id.value, client);
    return 'added';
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
