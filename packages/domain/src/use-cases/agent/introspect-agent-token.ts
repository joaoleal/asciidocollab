import { AUDIT_AGENT_TOKEN_INTROSPECTED } from '../../audit-actions';
import type { AgentClient } from '../../entities/agent/agent-client';
import type { AgentOAuthError } from '../../errors/agent/agent-oauth-error';
import type { AgentRefusedError } from '../../errors/agent/agent-refused';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { AgentGrantRepository } from '../../ports/agent/agent-grant.repository';
import type { AgentTokenRepository } from '../../ports/agent/agent-token.repository';
import type { Logger } from '../../ports/observability/logger';
import type { Clock } from '../../ports/time/clock';
import { hashCredential } from '../../services/agent-credentials';
import type { InstanceAgentSettings } from '../../services/instance-agent-settings';
import type { Result } from '../../types/result';
import type { RequestContext } from '../../types/request-context';
import { recordAuditSuccess } from '../audit-recording';
import { grantAuthorizationDetails } from './issue-agent-tokens';
import type { GrantedAuthorizationDetail } from './issue-agent-tokens';
import { authenticateClient, oauthFailure, refuseWhileAgentsOff, resourceOf } from './oauth-request';
import type { AgentServerAddresses, ClientCredentials } from './oauth-request';

/** An RFC 7662 introspection answer; only `active` for a token the caller may not see. */
export type AgentTokenIntrospection =
  | { readonly active: false }
  | {
      readonly active: true;
      /** The grant's scopes, space separated. */
      readonly scope: string;
      /** The `client_id` the token was issued to. */
      readonly client_id: string;
      /** The user who delegated. */
      readonly sub: string;
      /** Expiry, in seconds since the epoch. */
      readonly exp: number;
      /** The key the token is bound to. */
      readonly cnf: { readonly jkt: string };
      /** The interface the token is valid for. */
      readonly aud: string;
      /** What the grant reaches. */
      readonly authorization_details: readonly GrantedAuthorizationDetail[];
    };

/** An introspection request. */
export interface IntrospectAgentTokenCommand {
  /** How the calling client identified itself; must be a confidential client. */
  readonly credentials: ClientCredentials;
  /** The `token` parameter. */
  readonly token: string;
  /** Request origin, for the audit. */
  readonly context?: RequestContext;
}

/** The stores and services an introspection reads. */
export interface IntrospectAgentTokenDependencies {
  /** Registered clients. */
  readonly clients: AgentClientRepository;
  /** Stored credentials. */
  readonly tokens: AgentTokenRepository;
  /** Grants. */
  readonly grants: AgentGrantRepository;
  /** Instance mode. */
  readonly settings: InstanceAgentSettings;
  /** The audit log; every call is recorded. */
  readonly auditLogs: AuditLogRepository;
  /** The time of the call. */
  readonly clock: Clock;
  /** The public addresses, for `aud`. */
  readonly addresses: AgentServerAddresses;
  /** Sink for an audit write that failed. */
  readonly logger?: Logger;
}

/**
 * Answers an introspection (RFC 7662) for a confidential client: the token's details only when it is
 * live and was issued to the calling client, `{ active: false }` for anything else (a token of a client
 * that is no longer approved included), so a client learns nothing about another client's tokens. Public
 * clients cannot introspect, nor can a client that is not approved. Every call is audited.
 */
export class IntrospectAgentTokenUseCase {
  /**
   * @param deps - Clients, tokens, grants, settings, audit, clock and addresses.
   */
  constructor(private readonly deps: IntrospectAgentTokenDependencies) {}

  /**
   * Checks who is asking, before any token is looked at, so the caller can be counted by a proven identity.
   *
   * @param credentials - How the calling client identified itself.
   * @returns The confidential client, `invalid_client` for a public or unauthenticated caller,
   *   `unauthorized_client` for a client that is not approved (pending, suspended or removed), as the token
   *   endpoint answers, or the instance refusal.
   * @throws {Error} Only on a storage failure.
   */
  async authenticateCaller(credentials: ClientCredentials): Promise<Result<AgentClient, AgentOAuthError | AgentRefusedError>> {
    const off = await refuseWhileAgentsOff(this.deps.settings);
    if (off !== null) return { success: false, error: off };
    const client = await authenticateClient(this.deps.clients, credentials);
    if (!client.success) return client;
    if (!client.value.isConfidential()) return oauthFailure('invalid_client', 'Only confidential clients may introspect.');
    if (!client.value.isUsable()) return oauthFailure('unauthorized_client', 'The client is not approved on this instance.');
    return client;
  }

  /**
   * Answers the introspection.
   *
   * @param command - The request.
   * @returns The answer, `invalid_client` for a public or unauthenticated caller, `unauthorized_client` for a
   *   client that is not approved, or the instance refusal.
   * @throws {Error} Only on a storage failure.
   */
  async execute(command: IntrospectAgentTokenCommand): Promise<Result<AgentTokenIntrospection, AgentOAuthError | AgentRefusedError>> {
    const client = await this.authenticateCaller(command.credentials);
    if (!client.success) return client;
    const answer = await this.inspect(command.token, client.value.id.value);
    await recordAuditSuccess(
      this.deps.auditLogs,
      {
        actorId: null,
        projectId: null,
        action: AUDIT_AGENT_TOKEN_INTROSPECTED,
        resourceType: 'AgentClient',
        resourceId: client.value.id.value,
        metadata: { agentClientId: client.value.id.value, active: answer.active },
        ...(command.context === undefined ? {} : { context: command.context }),
      },
      this.deps.logger,
    );
    return { success: true, value: answer };
  }

  /**
   * Looks the token up for the calling client.
   *
   * @param token - The presented token.
   * @param callerId - The calling client's record id.
   * @returns The answer.
   */
  private async inspect(token: string, callerId: string): Promise<AgentTokenIntrospection> {
    const inactive: AgentTokenIntrospection = { active: false };
    const now = this.deps.clock.now();
    const stored = await this.deps.tokens.findByHash(hashCredential(token));
    if (stored === null || stored.expiresAt.getTime() <= now.getTime()) return inactive;
    // A refresh token is kept after its renewal only to detect reuse; it can never be used again.
    if (stored.usedAt !== null) return inactive;
    const grant = await this.deps.grants.findById(stored.grantId);
    if (grant?.agentClientId.value !== callerId || !grant.isUsableAt(now)) return inactive;
    const client = await this.deps.clients.findById(grant.agentClientId);
    // The caller was checked first, but a suspension or removal may land before this read.
    if (client === null || !client.isUsable()) return inactive;
    return {
      active: true,
      scope: grant.scopes.join(' '),
      client_id: client.clientId,
      sub: grant.userId.value,
      exp: Math.floor(stored.expiresAt.getTime() / 1000),
      cnf: { jkt: stored.jkt },
      aud: resourceOf(stored.audience, this.deps.addresses),
      authorization_details: grantAuthorizationDetails(grant),
    };
  }
}
