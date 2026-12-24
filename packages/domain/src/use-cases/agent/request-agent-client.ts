import { randomUUID } from 'node:crypto';
import { AUDIT_AGENT_CLIENT_REQUESTED } from '../../audit-actions';
import { AgentClient } from '../../entities/agent/agent-client';
import type { AgentOAuthError } from '../../errors/agent/agent-oauth-error';
import type { AgentRefusedError } from '../../errors/agent/agent-refused';
import { AgentRequestsFullError } from '../../errors/agent/agent-requests-full';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { AgentClientRepository, ClientRequestLimits } from '../../ports/agent/agent-client.repository';
import type { Logger } from '../../ports/observability/logger';
import type { Clock } from '../../ports/time/clock';
import type { InstanceAgentSettings } from '../../services/instance-agent-settings';
import type { RequestContext } from '../../types/request-context';
import type { Result } from '../../types/result';
import { ClientIdPage } from '../../value-objects/agent/client-id-page';
import { Timestamps } from '../../value-objects/common/timestamps';
import { AgentClientId } from '../../value-objects/ids/agent-client-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { recordAuditSuccess } from '../audit-recording';
import { GetAgentRequestStatusUseCase, viewOfClient } from './agent-request-status';
import type { AgentRequestView } from './agent-request-status';

/** How many requested programs may wait for an administrator: 5 of one person, 100 on the instance. */
export const CLIENT_REQUEST_LIMITS: ClientRequestLimits = { perUser: 5, inInstance: 100 };

/** A person's request that an administrator decide on a program. */
export interface RequestAgentClientCommand {
  /** The `client_id` the program sent. */
  readonly clientId: string;
  /** The signed-in person, whose email address is confirmed. */
  readonly userId: UserId;
  /** Request origin, for the audit. */
  readonly context?: RequestContext;
}

/** What recording a request reads and writes. */
export interface RequestAgentClientDependencies {
  /** Registered clients. */
  readonly clients: AgentClientRepository;
  /** The instance mode; nothing is recorded while agents are off. */
  readonly settings: InstanceAgentSettings;
  /** The audit log; a request is recorded once, when it is stored. */
  readonly auditLogs: AuditLogRepository;
  /** The time of the request. */
  readonly clock: Clock;
  /** Sink for an audit write that failed. */
  readonly logger?: Logger;
}

/** Every way a request is refused. */
export type RequestAgentClientError = AgentRefusedError | AgentOAuthError | AgentRequestsFullError;

/**
 * Records that a person asks for an unknown program, for an administrator to review. The program's page is not
 * read here, so a stranger cannot make this server call an address: the request holds the address alone, shown under
 * its host's name, without any return address.
 */
export class RequestAgentClientUseCase {
  private readonly status: GetAgentRequestStatusUseCase;

  /**
   * @param deps - Clients, the instance mode, audit and clock.
   */
  constructor(private readonly deps: RequestAgentClientDependencies) {
    this.status = new GetAgentRequestStatusUseCase(deps);
  }

  /**
   * Records the request once per address. A program already known keeps its state, whatever that is.
   *
   * @param command - The program and who asks for it.
   * @returns Where the program stands now, a refusal while agents are off, `invalid_client` for an id that is neither
   *   known nor an acceptable ID-page address, or "too many waiting".
   * @throws {Error} Only on a storage failure.
   */
  async execute(command: RequestAgentClientCommand): Promise<Result<AgentRequestView, RequestAgentClientError>> {
    const standing = await this.status.execute(command.clientId);
    if (!standing.success || standing.value.status !== 'unknown') return standing;
    const page = ClientIdPage.create(standing.value.clientId);
    const now = this.deps.clock.now();
    const client = AgentClient.create(
      {
        id: AgentClientId.create(randomUUID()),
        clientId: page.value,
        name: page.displayName,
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
    if (outcome === 'limit') return { success: false, error: new AgentRequestsFullError() };
    // Another request stored it in the meantime.
    if (outcome === 'exists') return this.status.execute(page.value);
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
    return { success: true, value: viewOfClient(client) };
  }
}
