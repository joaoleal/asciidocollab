import { AUDIT_AGENT_TOKEN_REUSE_DETECTED } from '../../audit-actions';
import type { AgentOAuthError } from '../../errors/agent/agent-oauth-error';
import type { AgentRefusedError } from '../../errors/agent/agent-refused';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { AgentGrantRepository } from '../../ports/agent/agent-grant.repository';
import type { AgentTokenRepository } from '../../ports/agent/agent-token.repository';
import type { Logger } from '../../ports/observability/logger';
import type { Clock } from '../../ports/time/clock';
import { constantTimeEquals, hashCredential } from '../../services/agent-credentials';
import type { EndAgentGrant } from '../../services/end-agent-grant';
import type { InstanceAgentSettings } from '../../services/instance-agent-settings';
import type { Result } from '../../types/result';
import type { RequestContext } from '../../types/request-context';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import { recordAuditSuccess } from '../audit-recording';
import type { IssueAgentTokensUseCase, IssuedAgentTokens } from './issue-agent-tokens';
import { authenticateClient, oauthFailure, refuseUnauthorizedClient, refuseWhileAgentsOff, refuseWhilePaused } from './oauth-request';
import type { ClientCredentials } from './oauth-request';

/** A token request with `grant_type=refresh_token`. */
export interface RefreshAgentTokenCommand {
  /** How the client identified itself. */
  readonly credentials: ClientCredentials;
  /** The `refresh_token` parameter. */
  readonly refreshToken: string;
  /** Thumbprint of the key the request's verified DPoP proof was signed with. */
  readonly jkt: string;
  /** Request origin, for the audit. */
  readonly context?: RequestContext;
}

/** The stores and services a renewal touches. */
export interface RefreshAgentTokenDependencies {
  /** Registered clients. */
  readonly clients: AgentClientRepository;
  /** Stored credentials. */
  readonly tokens: AgentTokenRepository;
  /** Grants. */
  readonly grants: AgentGrantRepository;
  /** Revokes a grant whose refresh token was replayed or presented with another key. */
  readonly endAgentGrant: EndAgentGrant;
  /** Issues the replacement tokens. */
  readonly issueTokens: IssueAgentTokensUseCase;
  /** Instance mode. */
  readonly settings: InstanceAgentSettings;
  /** The audit log, for a detected reuse. */
  readonly auditLogs: AuditLogRepository;
  /** The time of the renewal. */
  readonly clock: Clock;
  /** Sink for an audit write that failed. */
  readonly logger?: Logger;
}

/**
 * Renews an agent's tokens: the refresh token is replaced by a new one in the same family, atomically,
 * so one of two concurrent renewals wins. A refresh token presented after it was replaced means it was
 * copied, so the grant is revoked (`REFRESH_REUSE`); one presented with a key other than the one it is
 * bound to revokes the grant too (`KEY_MISMATCH`). An expired grant is refused, and
 * a paused one for as long as it is paused; both keep their refresh token unspent.
 */
export class RefreshAgentTokenUseCase {
  /**
   * @param deps - Clients, tokens, grants, revocation, issuing, settings, audit and clock.
   */
  constructor(private readonly deps: RefreshAgentTokenDependencies) {}

  /**
   * Renews the tokens.
   *
   * @param command - The token request.
   * @returns The new tokens, or the OAuth error or instance refusal to answer.
   * @throws {Error} Only on a storage failure.
   */
  async execute(command: RefreshAgentTokenCommand): Promise<Result<IssuedAgentTokens, AgentOAuthError | AgentRefusedError>> {
    const off = await refuseWhileAgentsOff(this.deps.settings);
    if (off !== null) return { success: false, error: off };
    const client = await authenticateClient(this.deps.clients, command.credentials);
    if (!client.success) return client;
    const unauthorized = refuseUnauthorizedClient(client.value, 'refresh_token');
    if (unauthorized !== null) return { success: false, error: unauthorized };
    const invalid = oauthFailure<IssuedAgentTokens>('invalid_grant', 'The refresh token is invalid.');
    const now = this.deps.clock.now();
    const hash = hashCredential(command.refreshToken);
    const stored = await this.deps.tokens.findByHash(hash);
    if (stored?.kind !== 'REFRESH') return invalid;
    const grant = await this.deps.grants.findById(stored.grantId);
    if (grant === null || !grant.agentClientId.equals(client.value.id)) return invalid;
    if (!constantTimeEquals(command.jkt, stored.jkt)) {
      await this.end(grant.id, 'KEY_MISMATCH', command.context);
      return invalid;
    }
    if (grant.isPausedAt(now)) return refuseWhilePaused();
    if (!grant.isUsableAt(now)) return invalid;
    const rotation = await this.deps.tokens.rotateRefresh(hash, now);
    if (rotation.outcome === 'reused') {
      await recordAuditSuccess(
        this.deps.auditLogs,
        {
          actorId: null,
          projectId: null,
          action: AUDIT_AGENT_TOKEN_REUSE_DETECTED,
          resourceType: 'AgentGrant',
          resourceId: grant.id.value,
          metadata: { via: 'agent', grantId: grant.id.value, agentClientId: client.value.id.value, familyId: stored.familyId },
          ...(command.context === undefined ? {} : { context: command.context }),
        },
        this.deps.logger,
      );
      await this.end(grant.id, 'REFRESH_REUSE', command.context);
      return invalid;
    }
    if (rotation.outcome !== 'rotated') return invalid;
    const tokens = await this.deps.issueTokens.execute({
      grant,
      client: client.value,
      audience: rotation.token.audience,
      jkt: rotation.token.jkt,
      familyId: rotation.token.familyId,
      ...(command.context === undefined ? {} : { context: command.context }),
    });
    return { success: true, value: tokens };
  }

  /**
   * Revokes the grant for a credential misuse, as the system.
   *
   * @param grantId - The grant the misused token belongs to.
   * @param reason - The misuse.
   * @param context - Request origin.
   * @returns Resolves once the grant and its credentials are revoked.
   */
  private async end(grantId: AgentGrantId, reason: 'KEY_MISMATCH' | 'REFRESH_REUSE', context?: RequestContext): Promise<void> {
    await this.deps.endAgentGrant.revoke(grantId, reason, { actorId: null, ...(context === undefined ? {} : { context }) });
  }
}
