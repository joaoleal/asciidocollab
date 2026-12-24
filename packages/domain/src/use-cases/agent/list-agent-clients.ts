import type { AgentClientState } from '@asciidocollab/primitives';
import type { AgentClient } from '../../entities/agent/agent-client';
import type { PermissionDeniedError } from '../../errors/common/permission-denied';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { AgentGrantRepository } from '../../ports/agent/agent-grant.repository';
import type { Logger } from '../../ports/observability/logger';
import type { UserRepository } from '../../ports/user/user.repository';
import type { RequestContext } from '../../types/request-context';
import type { Result } from '../../types/result';
import type { UserId } from '../../value-objects/ids/user-id';
import { keyedPage } from './keyed-page';
import { requireAdministrator } from './require-administrator';

/** Largest page the client list returns. */
export const AGENT_CLIENT_PAGE_MAX = 100;

/** A search of the instance's clients. */
export interface ListAgentClientsQuery {
  /** Text matched, case-insensitively, against the name and the public client id. */
  readonly q?: string;
  /** Only clients in this state; without it, every client that was not removed. */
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

/** What the client list reads, and where it records a refusal. */
export interface ListAgentClientsDependencies {
  /** Registered clients. */
  readonly clients: AgentClientRepository;
  /** Grants, counted per client. */
  readonly grants: AgentGrantRepository;
  /** People, for the administrator flag and the name of who asked for a program. */
  readonly users: Pick<UserRepository, 'findById'>;
  /** The audit log, for a refusal. */
  readonly auditLogs: AuditLogRepository;
  /** Sink for an audit write that failed. */
  readonly logger?: Logger;
}

/** The resource a refusal to list names. */
const EVERY_CLIENT = { type: 'AgentClient', id: 'all' } as const;

/** Lists the instance's agent clients for administrators: searchable, filterable by state, paged, those waiting for approval first. */
export class ListAgentClientsUseCase {
  /**
   * @param deps - Clients, grants, people and the audit log.
   */
  constructor(private readonly deps: ListAgentClientsDependencies) {}

  /**
   * Lists one page.
   *
   * @param actorId - The signed-in user.
   * @param query - Search text, state, cursor and page size.
   * @param context - Request origin, recorded with a refusal.
   * @returns The page with each client's live grant count and requester, or a refusal for anyone but an administrator.
   * @throws {Error} Only on a storage failure.
   */
  async execute(actorId: UserId, query: ListAgentClientsQuery, context?: RequestContext): Promise<Result<AgentClientPage, PermissionDeniedError>> {
    const denied = await requireAdministrator(this.deps, { actorId, context }, EVERY_CLIENT);
    if (denied !== null) return { success: false, error: denied };
    const text = query.q?.trim().toLowerCase() ?? '';
    const limit = Math.min(Math.max(query.limit ?? 50, 1), AGENT_CLIENT_PAGE_MAX);
    const all = await this.deps.clients.listAll();
    const matching = all
      .filter((client) => (query.state === undefined ? client.state !== 'REMOVED' : client.state === query.state))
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
    for (const client of page) items.push(await this.item(client));
    return { success: true, value: { items, total: matching.length, nextCursor: next } };
  }

  /**
   * Describes one client as the list does, for the answer to an action on it.
   *
   * @param actorId - The signed-in user.
   * @param client - A stored client.
   * @param context - Request origin, recorded with a refusal.
   * @returns The client with its live grant count and requester, or a refusal for anyone but an administrator.
   * @throws {Error} Only on a storage failure.
   */
  async describe(actorId: UserId, client: AgentClient, context?: RequestContext): Promise<Result<AgentClientListItem, PermissionDeniedError>> {
    const denied = await requireAdministrator(this.deps, { actorId, context }, { type: 'AgentClient', id: client.id.value });
    if (denied !== null) return { success: false, error: denied };
    return { success: true, value: await this.item(client) };
  }

  /** Adds the live grant count and the requester's name. */
  private async item(client: AgentClient): Promise<AgentClientListItem> {
    const grants = await this.deps.grants.listForClient(client.id);
    const requester = client.requestedByUserId === null ? null : await this.deps.users.findById(client.requestedByUserId);
    return {
      client,
      grantCount: grants.length,
      requestedBy: requester === null ? null : { id: requester.id, displayName: requester.displayName },
    };
  }
}
