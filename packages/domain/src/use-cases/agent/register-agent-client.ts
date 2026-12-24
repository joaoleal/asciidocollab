import { randomUUID } from 'node:crypto';
import type { AgentClientCreationRoute } from '@asciidocollab/primitives';
import { AUDIT_AGENT_CLIENT_REGISTERED } from '../../audit-actions';
import { AgentClient } from '../../entities/agent/agent-client';
import { AgentRefusedError } from '../../errors/agent/agent-refused';
import type { AgentOAuthError } from '../../errors/agent/agent-oauth-error';
import { PermissionDeniedError } from '../../errors/common/permission-denied';
import { ValidationError } from '../../errors/common/validation-error';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { Logger } from '../../ports/observability/logger';
import type { Clock } from '../../ports/time/clock';
import type { UserRepository } from '../../ports/user/user.repository';
import { hashCredential, newCredential } from '../../services/agent-credentials';
import type { InstanceAgentSettings } from '../../services/instance-agent-settings';
import type { Result } from '../../types/result';
import type { RequestContext } from '../../types/request-context';
import { Timestamps } from '../../value-objects/common/timestamps';
import { AgentRefusal } from '../../value-objects/agent/agent-refusal';
import { AgentClientId } from '../../value-objects/ids/agent-client-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { recordAuditSuccess } from '../audit-recording';
import { oauthFailure } from './oauth-request';
import { requireAdministrator } from './require-administrator';

/** A client registration, from an administrator or from the client itself (RFC 7591). */
export interface RegisterAgentClientCommand {
  /** The administrator registering it, or null for a dynamic registration. */
  readonly actorId: UserId | null;
  /** `ADMIN` or `DYNAMIC_REGISTRATION`. */
  readonly via: AgentClientCreationRoute;
  /** The name people see on consent and in lists; plain text, at most 60 characters. */
  readonly name: string;
  /** Exact `https` redirect URIs, or loopback `http` ones for native clients. */
  readonly redirectUris: readonly string[];
  /** The grant types it will use. */
  readonly grantTypes: readonly string[];
  /** Whether it can keep a secret (and gets one). */
  readonly confidential: boolean;
  /** Request origin, for the audit. */
  readonly context?: RequestContext;
}

/** A registered client and, once, its secret. */
export interface RegisteredAgentClient {
  /** The stored client, `PENDING` until an administrator approves it. */
  readonly client: AgentClient;
  /** The secret of a confidential client, shown this one time and stored only as a hash; null for a public one. */
  readonly clientSecret: string | null;
}

/** Every way a registration is refused. */
export type RegisterAgentClientError = AgentOAuthError | AgentRefusedError | PermissionDeniedError;

/** The stores and settings a registration touches. */
export interface RegisterAgentClientDependencies {
  /** Registered clients. */
  readonly clients: AgentClientRepository;
  /** Users, for the administrator flag. */
  readonly users: Pick<UserRepository, 'findById'>;
  /** Instance mode and whether clients may register themselves. */
  readonly settings: InstanceAgentSettings;
  /** The audit log. */
  readonly auditLogs: AuditLogRepository;
  /** The time of registration. */
  readonly clock: Clock;
  /** Sink for an audit write that failed. */
  readonly logger?: Logger;
}

/**
 * Registers an agent client. Every new client starts `PENDING` and cannot be granted anything until an
 * administrator approves it. Only an administrator adds one by hand. A dynamic registration is refused while agents are off or self-registration
 * is closed. Redirect URIs must be exact (no wildcards or fragments) and the name plain text; a
 * confidential client's secret is returned once and kept only as a hash.
 */
export class RegisterAgentClientUseCase {
  /**
   * @param deps - Clients, users, settings, audit and clock.
   */
  constructor(private readonly deps: RegisterAgentClientDependencies) {}

  /**
   * Registers the client.
   *
   * @param command - The registration.
   * @returns The client and its one-time secret, `invalid_client_metadata`, the instance refusal, or a refusal for
   *   anyone but an administrator who adds one by hand.
   * @throws {Error} Only on a storage failure.
   */
  async execute(command: RegisterAgentClientCommand): Promise<Result<RegisteredAgentClient, RegisterAgentClientError>> {
    if (command.via === 'DYNAMIC_REGISTRATION') {
      const open = (await this.deps.settings.mode()) !== 'off' && (await this.deps.settings.clientSelfRegistration());
      if (!open) return { success: false, error: new AgentRefusedError(AgentRefusal.create('instance_setting')) };
    } else {
      const denied = await this.refuseByHand(command);
      if (denied !== null) return { success: false, error: denied };
    }
    const clientSecret = command.confidential ? newCredential() : null;
    const now = this.deps.clock.now();
    let client: AgentClient;
    try {
      client = AgentClient.create(
        {
          id: AgentClientId.create(randomUUID()),
          clientId: `ac_${randomUUID().replaceAll('-', '')}`,
          name: command.name,
          ownerUserId: command.actorId,
          redirectUris: command.redirectUris,
          grantTypes: command.grantTypes,
          secretHash: clientSecret === null ? null : hashCredential(clientSecret),
          state: 'PENDING',
          createdVia: command.via,
        },
        new Timestamps(now, now),
      );
    } catch (error) {
      if (error instanceof ValidationError) return oauthFailure('invalid_client_metadata', error.message);
      throw error;
    }
    await this.deps.clients.save(client);
    await recordAuditSuccess(
      this.deps.auditLogs,
      {
        actorId: command.actorId,
        projectId: null,
        action: AUDIT_AGENT_CLIENT_REGISTERED,
        resourceType: 'AgentClient',
        resourceId: client.id.value,
        metadata: { agentClientId: client.id.value, name: client.name, via: command.via, confidential: command.confidential },
        ...(command.context === undefined ? {} : { context: command.context }),
      },
      this.deps.logger,
    );
    return { success: true, value: { client, clientSecret } };
  }

  /** Refuses a client added by hand by nobody, or by anyone but an instance administrator. */
  private async refuseByHand({ actorId, context }: RegisterAgentClientCommand): Promise<PermissionDeniedError | null> {
    const resource = { type: 'AgentClient', id: 'new' } as const;
    if (actorId === null) return new PermissionDeniedError('Permission denied', resource.type, resource.id, 'not_admin');
    return requireAdministrator(this.deps, { actorId, context }, resource);
  }
}
