import { randomUUID } from 'node:crypto';
import { AUDIT_AGENT_CLIENT_REGISTERED } from '../../audit-actions';
import { AgentClient } from '../../entities/agent/agent-client';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { Logger } from '../../ports/observability/logger';
import type { Clock } from '../../ports/time/clock';
import { Timestamps } from '../../value-objects/common/timestamps';
import { AgentClientId } from '../../value-objects/ids/agent-client-id';
import { recordAuditSuccess } from '../audit-recording';

/** One program that comes allowed with the installation. */
export interface PreconfiguredAgentClient {
  /** Address of its ID page, or the shipped id people put in its settings. */
  readonly clientId: string;
  /** Name shown to people; for a program with an ID page, exactly the page's own. */
  readonly name: string;
  /** Where it may receive access; for a program with an ID page, a copy of the page's usable addresses. */
  readonly redirectUris: readonly string[];
}

/** What adding the preconfigured programs reads and writes. */
export interface SeedPreconfiguredAgentClientsDependencies {
  /** Registered clients. */
  readonly clients: AgentClientRepository;
  /** The audit log; every program added is recorded. */
  readonly auditLogs: AuditLogRepository;
  /** The time the programs are added. */
  readonly clock: Clock;
  /** Sink for an audit write that failed. */
  readonly logger?: Logger;
}

/**
 * Adds the programs that come with the installation, approved, when the API starts. A program whose `clientId` is
 * already stored is left as it is in every state, so an administrator's suspension or removal survives restarts and
 * upgrades. Several servers may start at once.
 */
export class SeedPreconfiguredAgentClientsUseCase {
  /**
   * @param deps - Clients, audit and clock.
   */
  constructor(private readonly deps: SeedPreconfiguredAgentClientsDependencies) {}

  /**
   * Adds the programs that are not stored yet.
   *
   * @param entries - The shipped list.
   * @returns How many were added.
   * @throws {ValidationError} If an entry breaks a rule every client keeps.
   * @throws {Error} On a storage failure.
   */
  async execute(entries: readonly PreconfiguredAgentClient[]): Promise<number> {
    const now = this.deps.clock.now();
    let added = 0;
    for (const entry of entries) {
      const client = AgentClient.create(
        {
          id: AgentClientId.create(randomUUID()),
          clientId: entry.clientId,
          name: entry.name,
          ownerUserId: null,
          redirectUris: entry.redirectUris,
          grantTypes: ['authorization_code', 'refresh_token'],
          secretHash: null,
          state: 'APPROVED',
          createdVia: 'PRECONFIGURED',
        },
        new Timestamps(now, now),
      );
      if (!(await this.deps.clients.add(client))) continue;
      added += 1;
      await recordAuditSuccess(
        this.deps.auditLogs,
        {
          actorId: null,
          projectId: null,
          action: AUDIT_AGENT_CLIENT_REGISTERED,
          resourceType: 'AgentClient',
          resourceId: client.id.value,
          metadata: { agentClientId: client.id.value, name: client.name, via: client.createdVia, confidential: false },
        },
        this.deps.logger,
      );
    }
    return added;
  }
}
