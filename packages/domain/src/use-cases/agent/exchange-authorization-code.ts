import type { AgentOAuthError } from '../../errors/agent/agent-oauth-error';
import type { AgentRefusedError } from '../../errors/agent/agent-refused';
import type {
  AgentAuthorizationCodeRecord,
  AgentAuthorizationCodeRepository,
} from '../../ports/agent/agent-authorization-code.repository';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { AgentGrantRepository } from '../../ports/agent/agent-grant.repository';
import type { Clock } from '../../ports/time/clock';
import type { AgentClientId } from '../../value-objects/ids/agent-client-id';
import { constantTimeEquals, hashCredential, isPkceVerifier, pkceMatches } from '../../services/agent-credentials';
import type { EndAgentGrant } from '../../services/end-agent-grant';
import type { InstanceAgentSettings } from '../../services/instance-agent-settings';
import type { Result } from '../../types/result';
import type { RequestContext } from '../../types/request-context';
import type { IssueAgentTokensUseCase, IssuedAgentTokens } from './issue-agent-tokens';
import { authenticateClient, oauthFailure, refuseUnauthorizedClient, refuseWhileAgentsOff } from './oauth-request';
import type { ClientCredentials } from './oauth-request';

/** A token request with `grant_type=authorization_code`. */
export interface ExchangeAuthorizationCodeCommand {
  /** How the client identified itself. */
  readonly credentials: ClientCredentials;
  /** The `code` parameter. */
  readonly code: string;
  /** The `redirect_uri` parameter; must equal the one the code was issued for. */
  readonly redirectUri: string;
  /** The PKCE `code_verifier`. */
  readonly codeVerifier: string;
  /** Thumbprint of the key the request's verified DPoP proof was signed with. */
  readonly jkt: string;
  /** Request origin, for the audit. */
  readonly context?: RequestContext;
}

/** The stores and services a code exchange touches. */
export interface ExchangeAuthorizationCodeDependencies {
  /** Registered clients. */
  readonly clients: AgentClientRepository;
  /** Authorization codes, consumed here. */
  readonly codes: AgentAuthorizationCodeRepository;
  /** Grants the codes produced. */
  readonly grants: AgentGrantRepository;
  /** Revokes the grant of a code presented twice. */
  readonly endAgentGrant: EndAgentGrant;
  /** Issues the tokens. */
  readonly issueTokens: IssueAgentTokensUseCase;
  /** Instance mode. */
  readonly settings: InstanceAgentSettings;
  /** The time of the exchange. */
  readonly clock: Clock;
}

/**
 * Exchanges an authorization code for tokens: the client authenticates, the client, redirect URI, PKCE
 * verifier and committed DPoP key must all match the stored code, and only then is the code consumed
 * atomically. A request failing those checks leaves the code usable, so whoever lacks the verifier cannot
 * spend it. A code presented a second time by a request that passes every check revokes the grant it
 * produced (a stolen code was used), so neither use keeps access.
 */
export class ExchangeAuthorizationCodeUseCase {
  /**
   * @param deps - Clients, codes, grants, revocation, issuing, settings and clock.
   */
  constructor(private readonly deps: ExchangeAuthorizationCodeDependencies) {}

  /**
   * Exchanges the code.
   *
   * @param command - The token request.
   * @returns The tokens, or the OAuth error or instance refusal to answer.
   * @throws {Error} Only on a storage failure.
   */
  async execute(command: ExchangeAuthorizationCodeCommand): Promise<Result<IssuedAgentTokens, AgentOAuthError | AgentRefusedError>> {
    const off = await refuseWhileAgentsOff(this.deps.settings);
    if (off !== null) return { success: false, error: off };
    const client = await authenticateClient(this.deps.clients, command.credentials);
    if (!client.success) return client;
    const unauthorized = refuseUnauthorizedClient(client.value, 'authorization_code');
    if (unauthorized !== null) return { success: false, error: unauthorized };
    const invalid = oauthFailure<IssuedAgentTokens>('invalid_grant', 'The authorization code is invalid.');
    const now = this.deps.clock.now();
    const codeHash = hashCredential(command.code);
    const code = await this.deps.codes.findByHash(codeHash);
    if (code === null || !this.matchesBindings(code, client.value.id, command)) return invalid;
    const consumption = await this.deps.codes.consume(codeHash, now);
    if (consumption.outcome === 'unknown' || consumption.outcome === 'expired') return invalid;
    if (consumption.outcome === 'reused') {
      await this.deps.endAgentGrant.revoke(code.grantId, 'CODE_REUSE', {
        actorId: null,
        ...(command.context === undefined ? {} : { context: command.context }),
      });
      return invalid;
    }
    const grant = await this.deps.grants.findById(code.grantId);
    if (grant === null || !grant.isUsableAt(now)) return invalid;
    const tokens = await this.deps.issueTokens.execute({
      grant,
      client: client.value,
      audience: code.resource,
      jkt: command.jkt,
      ...(command.context === undefined ? {} : { context: command.context }),
    });
    return { success: true, value: tokens };
  }

  /**
   * Checks a request against the stored code before the code is used, so a request that fails here
   * neither spends the code nor counts as its reuse.
   *
   * @param code - The stored code, read without using it.
   * @param clientId - The authenticated client.
   * @param command - The token request.
   * @returns True when the client, redirect URI, PKCE verifier and committed DPoP key all match.
   */
  private matchesBindings(code: AgentAuthorizationCodeRecord, clientId: AgentClientId, command: ExchangeAuthorizationCodeCommand): boolean {
    if (!code.agentClientId.equals(clientId)) return false;
    if (!constantTimeEquals(command.redirectUri, code.redirectUri)) return false;
    if (!isPkceVerifier(command.codeVerifier) || !pkceMatches(command.codeVerifier, code.codeChallenge)) return false;
    return code.dpopJkt === null || constantTimeEquals(command.jkt, code.dpopJkt);
  }
}
