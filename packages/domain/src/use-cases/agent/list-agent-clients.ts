import type { AgentClientState } from '@asciidocollab/primitives';
import type { AgentClient } from '../../entities/agent/agent-client';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { AgentGrantRepository } from '../../ports/agent/agent-grant.repository';
import type { UserRepository } from '../../ports/user/user.repository';
import type { UserId } from '../../value-objects/ids/user-id';
import { keyedPage } from './keyed-page';

/** Largest page the client list returns. */
export const AGENT_CLIENT_PAGE_MAX = 100;

/** A search of the instance's clients. */
export interface ListAgentClientsQuery {
  /** Text matched, case-insensitively, against the name and the public client id. */
  readonly q?: string;
  /** Only clients in this state. */
  readonly state?: AgentClientState;
  /** The previous page's `nextCursor`. */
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
  /** The person whose attempt to connect asked for it, or null when nobody did or their account is gone. */
  readonly requestedBy: { readonly id: UserId; readonly displayName: string } | null;
}

/** One page of clients. */
export interface AgentClientPage {
  /** The clients, those waiting for approval first, then newest first. */
  readonly items: readonly AgentClientListItem[];
  /** How many clients match across all pages. */
  readonly total: number;
  /** The cursor of the next page, or null on the last one. */
  readonly nextCursor: string | null;
}

/** Lists the instance's agent clients for administrators: searchable, filterable by state, paged, those waiting for approval first. */
export class ListAgentClientsUseCase {
  /**
   * @param clients - Registered clients.
   * @param grants - Grants, counted per client.
   * @param users - People, for the name of who asked for a program.
   */
  constructor(
    private readonly clients: AgentClientRepository,
    private readonly grants: AgentGrantRepository,
    private readonly users: Pick<UserRepository, 'findById'>,
  ) {}

  /**
   * Lists one page.
   *
   * @param query - Search text, state, cursor and page size.
   * @returns The page with each client's live grant count and requester.
   * @throws {Error} Only on a storage failure.
   */
  async execute(query: ListAgentClientsQuery): Promise<AgentClientPage> {
    const text = query.q?.trim().toLowerCase() ?? '';
    const limit = Math.min(Math.max(query.limit ?? 50, 1), AGENT_CLIENT_PAGE_MAX);
    const all = await this.clients.listAll();
    const matching = all
      .filter((client) => query.state === undefined || client.state === query.state)
      .filter((client) => text === '' || client.name.toLowerCase().includes(text) || client.clientId.toLowerCase().includes(text));
    const { items: page, next } = keyedPage(
      matching,
      [
        { of: (client) => (client.state === 'PENDING' ? 0 : 1) },
        { of: (client) => client.createdAt.getTime(), descending: true },
      ],
      (client) => client.id.value,
      query.cursor ?? null,
      limit,
    );
    const items: AgentClientListItem[] = [];
    for (const client of page) items.push(await this.describe(client));
    return { items, total: matching.length, nextCursor: next };
  }

  /**
   * Describes one client as the list does, for the answer to an action on it.
   *
   * @param client - A stored client.
   * @returns The client with its live grant count and requester.
   * @throws {Error} Only on a storage failure.
   */
  async describe(client: AgentClient): Promise<AgentClientListItem> {
    const grants = await this.grants.listForClient(client.id);
    const requester = client.requestedByUserId === null ? null : await this.users.findById(client.requestedByUserId);
    return {
      client,
      grantCount: grants.length,
      requestedBy: requester === null ? null : { id: requester.id, displayName: requester.displayName },
    };
  }
}
