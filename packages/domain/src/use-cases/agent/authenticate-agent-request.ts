import type { AgentStreamToken } from './open-agent-stream';
import type { AgentTokenAudience } from '@asciidocollab/primitives';
import type { AgentClient } from '../../entities/agent/agent-client';
import type { AgentGrant } from '../../entities/agent/agent-grant';
import { AgentRequestRefusedError } from '../../errors/agent/agent-request-refused';
import type { DpopNonceRequiredError } from '../../errors/agent/dpop-nonce-required';
import { InvalidAgentTokenError } from '../../errors/agent/invalid-agent-token';
import type { InvalidDpopProofError } from '../../errors/agent/invalid-dpop-proof';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { AgentGrantRepository } from '../../ports/agent/agent-grant.repository';
import type { AgentTokenRepository } from '../../ports/agent/agent-token.repository';
import type { Clock } from '../../ports/time/clock';
import type { AgentPrincipal } from '../../services/agent-authorizer';
import { constantTimeEquals, hashCredential } from '../../services/agent-credentials';
import type { DpopProofCheck } from '../../services/dpop-proof-check';
import type { EndAgentGrant } from '../../services/end-agent-grant';
import type { InstanceAgentSettings } from '../../services/instance-agent-settings';
import type { Result } from '../../types/result';
import type { RequestContext } from '../../types/request-context';
import { AgentRefusal } from '../../value-objects/agent/agent-refusal';

/** The credentials an agent request carried and where it was sent. */
export interface AuthenticateAgentRequestCommand {
  /** The token from `Authorization: DPoP <token>`. */
  readonly accessToken: string;
  /** The `DPoP` header, or null when absent. */
  readonly proof: string | null;
  /** The request's HTTP method. */
  readonly method: string;
  /** The request URL from the configured public address and the path, without query or fragment. */
  readonly url: string;
  /** The interface the request was sent to. */
  readonly audience: AgentTokenAudience;
  /** Request origin, for a revocation's audit. */
  readonly context?: RequestContext;
}

/** An authenticated agent request. */
export interface AuthenticatedAgent {
  /** Who acts: the grant. */
  readonly principal: AgentPrincipal;
  /** The grant as read for this request. */
  readonly grant: AgentGrant;
  /** The client the token was issued to. */
  readonly client: AgentClient;
  /** Thumbprint of the key the request was signed with. */
  readonly jkt: string;
  /** `mcp` when the token was exchanged for an MCP token, so the MCP server makes the request for the agent. */
  readonly via: 'agent' | 'mcp';
  /** The stored token presented, which an event stream opened with it depends on. */
  readonly token: AgentStreamToken;
}

/** The stores and services authentication reads. */
export interface AuthenticateAgentRequestDependencies {
  /** Stored credentials. */
  readonly tokens: AgentTokenRepository;
  /** Grants. */
  readonly grants: AgentGrantRepository;
  /** Registered clients. */
  readonly clients: AgentClientRepository;
  /** The instance mode, which turns every agent away while agents are off. */
  readonly settings: Pick<InstanceAgentSettings, 'mode'>;
  /** The DPoP proof rule, with its replay cache and nonces. */
  readonly dpop: DpopProofCheck;
  /** Revokes a grant whose token is presented with another key. */
  readonly endAgentGrant: EndAgentGrant;
  /** The time of the request. */
  readonly clock: Clock;
}

/** Every way authentication fails. */
export type AgentAuthenticationError =
  | InvalidAgentTokenError
  | InvalidDpopProofError
  | DpopNonceRequiredError
  | AgentRequestRefusedError;

/**
 * Authenticates one agent request: the access token is looked up by its hash and must be a live access
 * token for this interface; the DPoP proof must be valid for this request, fresh, carry the current
 * nonce and never have been seen; the proof's key must be the token's (a valid token under another key
 * was stolen, so its grant is revoked with `KEY_MISMATCH`); the grant must be unexpired, agents allowed on
 * the instance, the grant active and its client approved. A refusal of the last three names the grant and client. The grant's last use is recorded at most once a minute.
 */
export class AuthenticateAgentRequestUseCase {
  /**
   * @param deps - Tokens, grants, clients, the instance mode, the DPoP rule, revocation and clock.
   */
  constructor(private readonly deps: AuthenticateAgentRequestDependencies) {}

  /**
   * Authenticates the request.
   *
   * @param command - The request's credentials and address.
   * @returns The acting grant, or why the request is not authenticated.
   * @throws {Error} Only on a storage failure.
   */
  async execute(command: AuthenticateAgentRequestCommand): Promise<Result<AuthenticatedAgent, AgentAuthenticationError>> {
    const invalid: Result<AuthenticatedAgent, AgentAuthenticationError> = { success: false, error: new InvalidAgentTokenError() };
    const now = this.deps.clock.now();
    const token = await this.deps.tokens.findByHash(hashCredential(command.accessToken));
    if (token?.kind !== 'ACCESS' || token.audience !== command.audience || token.expiresAt.getTime() <= now.getTime()) {
      return invalid;
    }
    const proof = await this.deps.dpop.check({
      proof: command.proof,
      method: command.method,
      url: command.url,
      accessToken: command.accessToken,
    });
    if (!proof.success) return proof;
    if (!constantTimeEquals(proof.value.jkt, token.jkt)) {
      await this.deps.endAgentGrant.revoke(token.grantId, 'KEY_MISMATCH', {
        actorId: null,
        ...(command.context === undefined ? {} : { context: command.context }),
      });
      return invalid;
    }
    const grant = await this.deps.grants.findById(token.grantId);
    if (grant === null || grant.state === 'REVOKED' || grant.expiresAt.getTime() <= now.getTime()) return invalid;
    const refused = (refusal: AgentRefusal): Result<AuthenticatedAgent, AgentAuthenticationError> => ({
      success: false,
      error: new AgentRequestRefusedError(refusal, grant.id, grant.agentClientId),
    });
    if ((await this.deps.settings.mode()) === 'off') return refused(AgentRefusal.create('instance_setting'));
    if (grant.state !== 'ACTIVE') return refused(AgentRefusal.create('grant_state', 'The grant is paused.'));
    const client = await this.deps.clients.findById(grant.agentClientId);
    if (client === null) return invalid;
    if (!client.isUsable()) {
      return refused(AgentRefusal.create('client_not_allowed', 'The agent client is not approved on this instance.'));
    }
    const used = grant.recordUse(now);
    if (used !== grant) await this.deps.grants.recordUse(grant.id, now);
    return { success: true, value: { principal: { grantId: grant.id }, grant: used, client, jkt: proof.value.jkt, via: token.subjectTokenId === null ? 'agent' : 'mcp', token: { id: token.id, expiresAt: token.expiresAt, subjectTokenId: token.subjectTokenId } } };
  }
}
