import { randomUUID } from 'node:crypto';
import { AUDIT_AGENT_CLIENT_REQUESTED } from '../../audit-actions';
import { AgentClient } from '../../entities/agent/agent-client';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { AgentClientRepository, ClientRequestLimits, ClientRequestOutcome } from '../../ports/agent/agent-client.repository';
import type { Logger } from '../../ports/observability/logger';
import type { Clock } from '../../ports/time/clock';
import type { RequestContext } from '../../types/request-context';
import type { ClientIdPage } from '../../value-objects/agent/client-id-page';
import { Timestamps } from '../../value-objects/common/timestamps';
import { AgentClientId } from '../../value-objects/ids/agent-client-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { recordAuditSuccess } from '../audit-recording';

/** How many requested programs may wait for an administrator: 5 of one person, 100 on the instance. */
export const CLIENT_REQUEST_LIMITS: ClientRequestLimits = { perUser: 5, inInstance: 100 };

/** A person's attempt to connect a program nobody knows yet. */
export interface RequestAgentClientCommand {
  /** The address the program sent as its `client_id`. */
  readonly page: ClientIdPage;
  /** The signed-in person, whose email address is confirmed. */
  readonly userId: UserId;
  /** Request origin, for the audit. */
  readonly context?: RequestContext;
}

/** What recording a request reads and writes. */
export interface RequestAgentClientDependencies {
  /** Registered clients. */
  readonly clients: AgentClientRepository;
  /** The audit log; a request is recorded once, when it is stored. */
  readonly auditLogs: AuditLogRepository;
  /** The time of the request. */
  readonly clock: Clock;
  /** Sink for an audit write that failed. */
  readonly logger?: Logger;
}

/**
 * Records that a person wants to connect an unknown program, for an administrator to review. The program's page is not
 * read here, so a stranger cannot make this server call an address: the request holds the address alone, shown under
 * its host's name, without any return address.
 */
export class RequestAgentClientUseCase {
  /**
   * @param deps - Clients, audit and clock.
   */
  constructor(private readonly deps: RequestAgentClientDependencies) {}

  /**
   * Records the request once per address.
   *
   * @param command - The address and who tried to connect it.
   * @returns Whether it was stored, was known already, or met a limit.
   * @throws {Error} Only on a storage failure.
   */
  async execute(command: RequestAgentClientCommand): Promise<ClientRequestOutcome> {
    const now = this.deps.clock.now();
    const client = AgentClient.create(
      {
        id: AgentClientId.create(randomUUID()),
        clientId: command.page.value,
        name: command.page.displayName,
        ownerUserId: null,
        redirectUris: [],
        grantTypes: ['authorization_code', 'refresh_token'],
        secretHash: null,
        state: 'PENDING',
        createdVia: 'METADATA_DOCUMENT',
        requestedByUserId: command.userId,
      },
      new Timestamps(now, now),
    );
    const outcome = await this.deps.clients.addRequest(client, CLIENT_REQUEST_LIMITS);
    if (outcome !== 'added') return outcome;
    await recordAuditSuccess(
      this.deps.auditLogs,
      {
        actorId: command.userId,
        projectId: null,
        action: AUDIT_AGENT_CLIENT_REQUESTED,
        resourceType: 'AgentClient',
        resourceId: client.id.value,
        metadata: { agentClientId: client.id.value, clientId: client.clientId },
        ...(command.context === undefined ? {} : { context: command.context }),
      },
      this.deps.logger,
    );
    return outcome;
  }
}
