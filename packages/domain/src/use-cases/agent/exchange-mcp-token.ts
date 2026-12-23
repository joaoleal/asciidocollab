import { randomUUID } from 'node:crypto';
import { AUDIT_AGENT_TOKEN_ISSUED } from '../../audit-actions';
import type { AgentOAuthError } from '../../errors/agent/agent-oauth-error';
import type { AgentRefusedError } from '../../errors/agent/agent-refused';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { AgentGrantRepository } from '../../ports/agent/agent-grant.repository';
import type { AgentTokenRepository } from '../../ports/agent/agent-token.repository';
import type { Logger } from '../../ports/observability/logger';
import type { Clock } from '../../ports/time/clock';
import { constantTimeEquals, hashCredential, newCredential } from '../../services/agent-credentials';
import type { DpopProofCheck } from '../../services/dpop-proof-check';
import type { EndAgentGrant } from '../../services/end-agent-grant';
import type { InstanceAgentSettings } from '../../services/instance-agent-settings';
import type { Result } from '../../types/result';
import type { RequestContext } from '../../types/request-context';
import { recordAuditSuccess } from '../audit-recording';
import { grantAuthorizationDetails } from './issue-agent-tokens';
import type { IssuedAgentTokens } from './issue-agent-tokens';
import { oauthFailure, refuseWhileAgentsOff, refuseWhilePaused } from './oauth-request';
import type { AgentServerAddresses } from './oauth-request';

/** The token-exchange grant's URN (RFC 8693). */
export const TOKEN_EXCHANGE_GRANT = 'urn:ietf:params:oauth:grant-type:token-exchange';

/** The token type of an access token (RFC 8693 §3), the only subject and issued type the exchange knows. */
export const ACCESS_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:access_token';

/**
 * The methods of the requests an MCP client sends to the MCP endpoint over Streamable HTTP: POST for
 * messages, GET to open a stream of server messages, DELETE to end a session. The MCP server forwards the
 * proof of whichever it serves, so the exchange accepts a proof of any of them, and of no other.
 */
export const MCP_TRANSPORT_METHODS: readonly string[] = ['GET', 'POST', 'DELETE'];

/** A token request with `grant_type` set to the token-exchange URN. */
export interface ExchangeMcpTokenCommand {
  /** The `subject_token`: an access token issued for the MCP server. */
  readonly subjectToken: string;
  /** The `subject_token_type`; must name an access token. */
  readonly subjectTokenType: string;
  /** The `resource`: must be the agent interface. */
  readonly resource: string;
  /** The `subject_dpop`: the DPoP proof the agent sent with its MCP request, or null when absent. */
  readonly subjectDpop: string | null;
  /** Thumbprint of the key of the caller's own verified DPoP proof; the issued token is bound to it. */
  readonly jkt: string;
  /** Request origin, for the audit. */
  readonly context?: RequestContext;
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
  /** The DPoP proof rule, with its replay cache. */
  readonly dpop: DpopProofCheck;
  /** Revokes a grant whose MCP token is proven with another key. */
  readonly endAgentGrant: EndAgentGrant;
  /** The audit log; every issue is recorded. */
  readonly auditLogs: AuditLogRepository;
  /** The time of the exchange. */
  readonly clock: Clock;
  /** The public addresses: the agent interface resource and the MCP URL the forwarded proof names. */
  readonly addresses: AgentServerAddresses;
  /** How long an exchanged token lives at most. */
  readonly lifetimes: { readonly exchangedTokenTtlMs: number };
  /** Sink for an audit write that failed. */
  readonly logger?: Logger;
}

/**
 * Exchanges a token issued for the MCP server for an agent-interface token (RFC 8693), so the MCP server
 * can call the agent interface for the agent. The result can never reach further than the MCP token: it
 * acts under the same grant, so any caller may ask. The caller presents the MCP token with the DPoP
 * proof the agent sent to the MCP server, which must be valid for an MCP request (a method of the MCP
 * transport, at the MCP address), no older than 60
 * seconds, bound to that token, signed by the token's key and never seen before; a proof signed by
 * another key means the token was stolen, and the grant is revoked. The issued token is bound to the
 * caller's own key, lives at most the configured few minutes and never past the MCP token or the grant,
 * has no refresh token, and is revoked with the MCP token. Its issue is audited as coming through MCP.
 */
export class ExchangeMcpTokenUseCase {
  /**
   * @param deps - Tokens, grants, clients, settings, the proof rule, revocation, audit, clock, addresses and lifetime.
   */
  constructor(private readonly deps: ExchangeMcpTokenDependencies) {}

  /**
   * Exchanges the token.
   *
   * @param command - The token request.
   * @returns The agent-interface token, or the OAuth error or instance refusal to answer.
   * @throws {Error} Only on a storage failure.
   */
  async execute(command: ExchangeMcpTokenCommand): Promise<Result<IssuedAgentTokens, AgentOAuthError | AgentRefusedError>> {
    const off = await refuseWhileAgentsOff(this.deps.settings);
    if (off !== null) return { success: false, error: off };
    if (command.subjectTokenType !== ACCESS_TOKEN_TYPE) {
      return oauthFailure('invalid_request', 'subject_token_type must name an access token.');
    }
    if (command.resource !== this.deps.addresses.agentApiResource) {
      return oauthFailure('invalid_target', 'An MCP token is exchanged only for the agent interface of this instance.');
    }
    const invalid = oauthFailure<IssuedAgentTokens>('invalid_grant', 'The subject token or its DPoP proof is invalid.');
    const now = this.deps.clock.now();
    const subject = await this.deps.tokens.findByHash(hashCredential(command.subjectToken));
    if (subject?.kind !== 'ACCESS' || subject.audience !== 'MCP' || subject.expiresAt.getTime() <= now.getTime()) return invalid;
    const proof = await this.deps.dpop.checkForwarded({
      proof: command.subjectDpop,
      methods: MCP_TRANSPORT_METHODS,
      url: this.deps.addresses.mcpResource,
      accessToken: command.subjectToken,
    });
    if (!proof.success) return invalid;
    if (!constantTimeEquals(proof.value.jkt, subject.jkt)) {
      await this.deps.endAgentGrant.revoke(subject.grantId, 'KEY_MISMATCH', {
        actorId: null,
        ...(command.context === undefined ? {} : { context: command.context }),
      });
      return invalid;
    }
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
      jkt: command.jkt,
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
      value: {
        accessToken,
        refreshToken: null,
        expiresIn: Math.max(0, Math.floor((expiry - now.getTime()) / 1000)),
        scopes: grant.scopes,
        authorizationDetails: grantAuthorizationDetails(grant),
      },
    };
  }
}
