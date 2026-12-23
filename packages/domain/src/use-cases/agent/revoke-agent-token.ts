import { AUDIT_AGENT_TOKEN_REVOKED } from '../../audit-actions';
import type { AgentOAuthError } from '../../errors/agent/agent-oauth-error';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { AgentGrantRepository } from '../../ports/agent/agent-grant.repository';
import type { AgentTokenRepository } from '../../ports/agent/agent-token.repository';
import type { StreamRegistry } from '../../ports/events/stream-registry';
import type { Logger } from '../../ports/observability/logger';
import { hashCredential } from '../../services/agent-credentials';
import type { EndAgentGrant } from '../../services/end-agent-grant';
import type { Result } from '../../types/result';
import type { RequestContext } from '../../types/request-context';
import { recordAuditSuccess } from '../audit-recording';
import { authenticateClient } from './oauth-request';
import type { ClientCredentials } from './oauth-request';

/** A revocation request (RFC 7009). */
export interface RevokeAgentTokenCommand {
  /** How the client identified itself. */
  readonly credentials: ClientCredentials;
  /** The `token` parameter: an access or a refresh token. */
  readonly token: string;
  /** Request origin, for the audit. */
  readonly context?: RequestContext;
}

/** The stores and services a revocation touches. */
export interface RevokeAgentTokenDependencies {
  /** Registered clients. */
  readonly clients: AgentClientRepository;
  /** Stored credentials. */
  readonly tokens: AgentTokenRepository;
  /** Grants, to check the token is the caller's. */
  readonly grants: AgentGrantRepository;
  /** Ends the grant when its refresh token is revoked. */
  readonly endAgentGrant: EndAgentGrant;
  /** Open event streams, closed at once when a token they depend on is revoked. */
  readonly streams: Pick<StreamRegistry, 'close'>;
  /** The audit log. */
  readonly auditLogs: AuditLogRepository;
  /** Sink for an audit write that failed. */
  readonly logger?: Logger;
}

/**
 * Revokes a token its client presents (RFC 7009). Revoking a refresh token ends the whole grant
 * (`TOKEN_REVOKED`); revoking an access token removes it and every token exchanged from it, and closes the
 * event streams opened with any of them on this server (another server's re-check closes its own). An unknown
 * token, or one issued to another client, is answered as a success with nothing changed. Stays available
 * while agents are off, so a client can always end what it started.
 */
export class RevokeAgentTokenUseCase {
  /**
   * @param deps - Clients, tokens, grants, revocation and audit.
   */
  constructor(private readonly deps: RevokeAgentTokenDependencies) {}

  /**
   * Revokes the token.
   *
   * @param command - The revocation request.
   * @returns Success whether or not a token was found, or `invalid_client` when the client fails to authenticate.
   * @throws {Error} Only on a storage failure.
   */
  async execute(command: RevokeAgentTokenCommand): Promise<Result<void, AgentOAuthError>> {
    const client = await authenticateClient(this.deps.clients, command.credentials);
    if (!client.success) return client;
    const done: Result<void, AgentOAuthError> = { success: true, value: undefined };
    const hash = hashCredential(command.token);
    const stored = await this.deps.tokens.findByHash(hash);
    if (stored === null) return done;
    const grant = await this.deps.grants.findById(stored.grantId);
    if (grant === null || !grant.agentClientId.equals(client.value.id)) return done;
    const context = command.context === undefined ? {} : { context: command.context };
    if (stored.kind === 'REFRESH') {
      await this.deps.endAgentGrant.revoke(grant.id, 'TOKEN_REVOKED', { actorId: null, ...context });
      return done;
    }
    if ((await this.deps.tokens.revoke(hash)) === null) return done;
    this.deps.streams.close({ kind: 'token', tokenId: stored.id }, 'grant_state');
    await recordAuditSuccess(
      this.deps.auditLogs,
      {
        actorId: null,
        projectId: null,
        action: AUDIT_AGENT_TOKEN_REVOKED,
        resourceType: 'AgentGrant',
        resourceId: grant.id.value,
        metadata: { via: 'agent', grantId: grant.id.value, agentClientId: client.value.id.value, kind: stored.kind },
        ...context,
      },
      this.deps.logger,
    );
    return done;
  }
}
