import type { AgentClientState } from '@asciidocollab/primitives';
import type { AgentClient } from '../../entities/agent/agent-client';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { AgentGrantRepository } from '../../ports/agent/agent-grant.repository';

/** Largest page the client list returns. */
export const AGENT_CLIENT_PAGE_MAX = 100;

/** A search of the instance's clients. */
export interface ListAgentClientsQuery {
  /** Text matched, case-insensitively, against the name and the public client id. */
  readonly q?: string;
  /** Only clients in this state. */
  readonly state?: AgentClientState;
  /** The last record id of the previous page. */
  readonly cursor?: string;
  /** Page size, at most {@link AGENT_CLIENT_PAGE_MAX}. */
  readonly limit?: number;
}

/** One client in the administrator's list. */
export interface AgentClientListItem {
  /** The client. */
  readonly client: AgentClient;
  /** Its grants that are not revoked; the number a removal must confirm. */
  readonly grantCount: number;
}

/** One page of clients. */
export interface AgentClientPage {
  /** The clients, newest first. */
  readonly items: readonly AgentClientListItem[];
  /** The cursor of the next page, or null on the last one. */
  readonly nextCursor: string | null;
}

/** Lists the instance's agent clients for administrators: searchable, filterable by state, paged, newest first. */
export class ListAgentClientsUseCase {
  /**
   * @param clients - Registered clients.
   * @param grants - Grants, counted per client.
   */
  constructor(
    private readonly clients: AgentClientRepository,
    private readonly grants: AgentGrantRepository,
  ) {}

  /**
   * Lists one page.
   *
   * @param query - Search text, state, cursor and page size.
   * @returns The page with each client's live grant count.
   * @throws {Error} Only on a storage failure.
   */
  async execute(query: ListAgentClientsQuery): Promise<AgentClientPage> {
    const text = query.q?.trim().toLowerCase() ?? '';
    const limit = Math.min(Math.max(query.limit ?? 50, 1), AGENT_CLIENT_PAGE_MAX);
    const all = await this.clients.listAll();
    const matching = all
      .filter((client) => query.state === undefined || client.state === query.state)
      .filter((client) => text === '' || client.name.toLowerCase().includes(text) || client.clientId.toLowerCase().includes(text))
      .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || a.id.value.localeCompare(b.id.value));
    const start = query.cursor === undefined ? 0 : matching.findIndex((client) => client.id.value === query.cursor) + 1;
    const page = matching.slice(start, start + limit);
    const items: AgentClientListItem[] = [];
    for (const client of page) {
      const grants = await this.grants.listForClient(client.id);
      items.push({ client, grantCount: grants.length });
    }
    const last = page.at(-1);
    return { items, nextCursor: last !== undefined && start + limit < matching.length ? last.id.value : null };
  }
}
