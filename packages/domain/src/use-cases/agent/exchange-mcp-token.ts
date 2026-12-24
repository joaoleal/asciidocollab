import { randomUUID } from 'node:crypto';
import { AUDIT_AGENT_TOKEN_ISSUED } from '../../audit-actions';
import type { AgentOAuthError } from '../../errors/agent/agent-oauth-error';
import type { AgentRefusedError } from '../../errors/agent/agent-refused';
import { InvalidAgentTokenError } from '../../errors/agent/invalid-agent-token';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { AgentGrantRepository } from '../../ports/agent/agent-grant.repository';
import type { AgentTokenRepository } from '../../ports/agent/agent-token.repository';
import type { Logger } from '../../ports/observability/logger';
import type { Clock } from '../../ports/time/clock';
import { hashCredential, newCredential } from '../../services/agent-credentials';
import type { InstanceAgentSettings } from '../../services/instance-agent-settings';
import type { Result } from '../../types/result';
import type { RequestContext } from '../../types/request-context';
import type { UserId } from '../../value-objects/ids/user-id';
import { recordAuditSuccess } from '../audit-recording';
import { refuseWhileAgentsOff, refuseWhilePaused } from './oauth-request';
import type { AgentServerAddresses } from './oauth-request';

/** The MCP server's request for a token it can call the agent interface with. */
export interface ExchangeMcpTokenCommand {
  /** The access token the agent presented to the MCP server. */
  readonly token: string;
  /** Request origin, for the audit. */
  readonly context?: RequestContext;
}

/** The token an exchange produced; the agent never sees it. */
export interface ExchangedAgentToken {
  /** The agent-interface token, stored only as a hash. */
  readonly accessToken: string;
  /** Seconds until it expires. */
  readonly expiresIn: number;
  /** The person whose grant it acts under, so the MCP server can limit what one person holds open. */
  readonly personId: UserId;
}

/** The stores and services an exchange reads and writes. */
export interface ExchangeMcpTokenDependencies {
  /** Stored credentials. */
  readonly tokens: AgentTokenRepository;
  /** Grants. */
  readonly grants: AgentGrantRepository;
  /** Registered clients. */
  readonly clients: AgentClientRepository;
  /** Instance mode. */
  readonly settings: InstanceAgentSettings;
  /** The audit log; every issue is recorded. */
  readonly auditLogs: AuditLogRepository;
  /** The time of the exchange. */
  readonly clock: Clock;
  /** The public addresses, for the audited resource. */
  readonly addresses: AgentServerAddresses;
  /** How long an exchanged token lives at most. */
  readonly lifetimes: { readonly exchangedTokenTtlMs: number };
  /** Sink for an audit write that failed. */
  readonly logger?: Logger;
}

/**
 * Exchanges a token issued for the MCP server for an agent-interface token, so the MCP server can call the agent
 * interface for the agent. The caller has proven to be the MCP server before this runs. The result can never reach
 * further than the MCP token: it acts under the same grant, lives at most the configured few minutes and never past the
 * MCP token or the grant, has no refresh token, and is revoked with the MCP token. Its issue is audited as coming
 * through MCP.
 */
export class ExchangeMcpTokenUseCase {
  /**
   * @param deps - Tokens, grants, clients, settings, audit, clock, addresses and lifetime.
   */
  constructor(private readonly deps: ExchangeMcpTokenDependencies) {}

  /**
   * Exchanges the token.
   *
   * @param command - What the agent presented, and where the request came from.
   * @returns The agent-interface token; "invalid token" for one that is unknown, expired, for the other interface, or
   *   whose grant ended or client is unusable; `temporarily_unavailable` for a paused grant; or the instance refusal.
   * @throws {Error} Only on a storage failure.
   */
  async execute(command: ExchangeMcpTokenCommand): Promise<
    Result<ExchangedAgentToken, InvalidAgentTokenError | AgentOAuthError | AgentRefusedError>
  > {
    const off = await refuseWhileAgentsOff(this.deps.settings);
    if (off !== null) return { success: false, error: off };
    const invalid: Result<ExchangedAgentToken, InvalidAgentTokenError> = { success: false, error: new InvalidAgentTokenError() };
    const now = this.deps.clock.now();
    const subject = await this.deps.tokens.findByHash(hashCredential(command.token));
    if (subject?.kind !== 'ACCESS' || subject.audience !== 'MCP' || subject.expiresAt.getTime() <= now.getTime()) return invalid;
    const grant = await this.deps.grants.findById(subject.grantId);
    if (grant?.isPausedAt(now) === true) return refuseWhilePaused();
    if (grant === null || !grant.isUsableAt(now)) return invalid;
    const client = await this.deps.clients.findById(grant.agentClientId);
    if (client === null || !client.isUsable()) return invalid;
    const expiry = Math.min(
      now.getTime() + this.deps.lifetimes.exchangedTokenTtlMs,
      subject.expiresAt.getTime(),
      grant.expiresAt.getTime(),
    );
    const accessToken = newCredential();
    await this.deps.tokens.save({
      id: randomUUID(),
      tokenHash: hashCredential(accessToken),
      grantId: grant.id,
      kind: 'ACCESS',
      audience: 'AGENT_API',
      familyId: subject.familyId,
      expiresAt: new Date(expiry),
      usedAt: null,
      subjectTokenId: subject.id,
    });
    await recordAuditSuccess(
      this.deps.auditLogs,
      {
        actorId: grant.userId,
        projectId: null,
        action: AUDIT_AGENT_TOKEN_ISSUED,
        resourceType: 'AgentGrant',
        resourceId: grant.id.value,
        metadata: {
          via: 'mcp',
          grantId: grant.id.value,
          agentClientId: client.id.value,
          agentName: client.name,
          resource: this.deps.addresses.agentApiResource,
        },
        ...(command.context === undefined ? {} : { context: command.context }),
      },
      this.deps.logger,
    );
    return {
      success: true,
      value: { accessToken, expiresIn: Math.max(0, Math.floor((expiry - now.getTime()) / 1000)), personId: grant.userId },
    };
  }
}
