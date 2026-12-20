import { randomUUID } from 'node:crypto';
import type { AgentScope, AgentTokenAudience } from '@asciidocollab/primitives';
import { AUDIT_AGENT_TOKEN_ISSUED, AUDIT_AGENT_TOKEN_REFRESHED } from '../../audit-actions';
import type { AgentClient } from '../../entities/agent/agent-client';
import type { AgentGrant } from '../../entities/agent/agent-grant';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { AgentTokenRepository } from '../../ports/agent/agent-token.repository';
import type { Logger } from '../../ports/observability/logger';
import type { Clock } from '../../ports/time/clock';
import { hashCredential, newCredential } from '../../services/agent-credentials';
import type { RequestContext } from '../../types/request-context';
import { recordAuditSuccess } from '../audit-recording';
import { AUTHORIZATION_DETAILS_TYPE, resourceOf } from './oauth-request';
import type { AgentServerAddresses } from './oauth-request';

/** The RFC 9396 detail echoed in a token response and an introspection: what the token reaches. */
export interface GrantedAuthorizationDetail {
  /** Always `asciidocollab_project`. */
  readonly type: typeof AUTHORIZATION_DETAILS_TYPE;
  /** The projects the grant still covers. */
  readonly projects: readonly string[];
  /** The path patterns; empty for every path. */
  readonly paths: readonly string[];
  /** When the grant ends, as an ISO time. */
  readonly expires_at: string;
}

/** The credentials one token request produced. */
export interface IssuedAgentTokens {
  /** The access token; shown to the agent once and stored only as a hash. */
  readonly accessToken: string;
  /** The refresh token, or null for a token that is not renewable. */
  readonly refreshToken: string | null;
  /** Seconds until the access token expires. */
  readonly expiresIn: number;
  /** The grant's scopes. */
  readonly scopes: readonly AgentScope[];
  /** What the token reaches. */
  readonly authorizationDetails: readonly GrantedAuthorizationDetail[];
}

/** One issue of an access token and, unless an exchange asks otherwise, a refresh token. */
export interface IssueAgentTokensCommand {
  /** The grant the tokens act under, already checked usable. */
  readonly grant: AgentGrant;
  /** The client they are issued to. */
  readonly client: AgentClient;
  /** The interface they are valid for. */
  readonly audience: AgentTokenAudience;
  /** Thumbprint of the DPoP key they are bound to. */
  readonly jkt: string;
  /** The refresh family to continue on a renewal; a new family otherwise. */
  readonly familyId?: string;
  /** Request origin, for the audit. */
  readonly context?: RequestContext;
}

/**
 * Describes what a grant reaches, in the shape RFC 9396 echoes.
 *
 * @param grant - The grant whose live projects, paths and expiry are described.
 * @returns One `asciidocollab_project` detail.
 */
export function grantAuthorizationDetails(grant: AgentGrant): GrantedAuthorizationDetail[] {
  return [
    {
      type: AUTHORIZATION_DETAILS_TYPE,
      projects: grant.liveProjectIds().map((projectId) => projectId.value),
      paths: grant.pathPatterns.map((pattern) => pattern.value),
      expires_at: grant.expiresAt.toISOString(),
    },
  ];
}

/**
 * Issues an access token (10 minutes, never past the grant) and a refresh token (ending with the
 * grant), both bound to the DPoP key and the requested interface, stored only as hashes, and audited.
 * The code exchange, the device poll and the renewal all issue through here.
 */
export class IssueAgentTokensUseCase {
  /**
   * @param tokens - Where token hashes are stored.
   * @param auditLog - Where every issue and renewal is recorded.
   * @param clock - The time of issue.
   * @param lifetimes - The access token lifetime.
   * @param lifetimes.accessTokenTtlMs - Access token lifetime in ms.
   * @param addresses - The public addresses, for the audited resource.
   * @param logger - Sink for an audit write that failed.
   */
  constructor(
    private readonly tokens: AgentTokenRepository,
    private readonly auditLog: AuditLogRepository,
    private readonly clock: Clock,
    private readonly lifetimes: { readonly accessTokenTtlMs: number },
    private readonly addresses: AgentServerAddresses,
    private readonly logger?: Logger,
  ) {}

  /**
   * Issues the tokens.
   *
   * @param command - The grant, client, audience, key and refresh family.
   * @returns The tokens to hand to the agent.
   * @throws {Error} Only on a storage failure.
   */
  async execute(command: IssueAgentTokensCommand): Promise<IssuedAgentTokens> {
    const { grant, client, audience, jkt } = command;
    const now = this.clock.now();
    const familyId = command.familyId ?? randomUUID();
    const accessExpiry = Math.min(now.getTime() + this.lifetimes.accessTokenTtlMs, grant.expiresAt.getTime());
    const accessToken = newCredential();
    const refreshToken = newCredential();
    const common = { grantId: grant.id, audience, jkt, familyId, usedAt: null, subjectTokenId: null };
    await this.tokens.save({
      ...common,
      id: randomUUID(),
      tokenHash: hashCredential(accessToken),
      kind: 'ACCESS',
      expiresAt: new Date(accessExpiry),
    });
    await this.tokens.save({
      ...common,
      id: randomUUID(),
      tokenHash: hashCredential(refreshToken),
      kind: 'REFRESH',
      expiresAt: grant.expiresAt,
    });
    await recordAuditSuccess(
      this.auditLog,
      {
        actorId: grant.userId,
        projectId: null,
        action: command.familyId === undefined ? AUDIT_AGENT_TOKEN_ISSUED : AUDIT_AGENT_TOKEN_REFRESHED,
        resourceType: 'AgentGrant',
        resourceId: grant.id.value,
        metadata: {
          via: 'agent',
          grantId: grant.id.value,
          agentClientId: client.id.value,
          agentName: client.name,
          resource: resourceOf(audience, this.addresses),
        },
        ...(command.context === undefined ? {} : { context: command.context }),
      },
      this.logger,
    );
    return {
      accessToken,
      refreshToken,
      expiresIn: Math.max(0, Math.floor((accessExpiry - now.getTime()) / 1000)),
      scopes: grant.scopes,
      authorizationDetails: grantAuthorizationDetails(grant),
    };
  }
}
