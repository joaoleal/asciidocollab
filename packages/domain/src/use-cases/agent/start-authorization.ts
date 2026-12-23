import type { AgentScope, AgentTokenAudience } from '@asciidocollab/primitives';
import type { AgentClient } from '../../entities/agent/agent-client';
import type { AgentOAuthError } from '../../errors/agent/agent-oauth-error';
import type { AgentRefusedError } from '../../errors/agent/agent-refused';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { AgentConsentRequests, AuthorizationQuery } from '../../ports/agent/agent-consent-requests';
import type { Clock } from '../../ports/time/clock';
import { isSha256Base64url } from '../../services/agent-credentials';
import type { InstanceAgentSettings } from '../../services/instance-agent-settings';
import type { Result } from '../../types/result';
import type { ProjectId } from '../../value-objects/ids/project-id';
import { ClientIdPage } from '../../value-objects/agent/client-id-page';
import type { UserId } from '../../value-objects/ids/user-id';
import type { RequestContext } from '../../types/request-context';
import {
  oauthFailure,
  parseAuthorizationDetails,
  parseScopes,
  refuseOtherResource,
  refuseUnauthorizedClient,
  refuseWhileAgentsOff,
  waitingForApproval,
} from './oauth-request';
import type { AgentServerAddresses } from './oauth-request';
import type { RefreshClientMetadataUseCase } from './refresh-client-metadata';
import type { RequestAgentClientUseCase } from './request-agent-client';

/** Longest `state` accepted, in characters. */
const MAX_STATE_LENGTH = 512;

/** Milliseconds in a day. */
const DAY_MS = 86_400_000;

/** How long a consent page stays decidable, in ms. */
export const CONSENT_REQUEST_TTL_MS = 600_000;

export type { AuthorizationQuery } from '../../ports/agent/agent-consent-requests';

/** A validated authorization request, as the consent page shows it. */
export interface AgentAuthorizationRequest {
  /** The client asking. */
  readonly client: AgentClient;
  /** Where the answer goes; a registered redirect URI. */
  readonly redirectUri: string;
  /** The client's `state`, or null. */
  readonly state: string | null;
  /** The PKCE S256 challenge. */
  readonly codeChallenge: string;
  /** What the tokens will be valid for: the MCP server. */
  readonly audience: AgentTokenAudience;
  /** The scopes asked for. */
  readonly scopes: readonly AgentScope[];
  /** The projects asked for; empty leaves the choice to the user. */
  readonly projectIds: readonly ProjectId[];
  /** The path patterns asked for; empty for every path. */
  readonly pathPatterns: readonly string[];
  /** The latest expiry the user may choose: the requested lifetime, capped by the instance's maximum. */
  readonly latestExpiry: Date;
}

/** The stores and settings an authorization request is checked against. */
export interface StartAuthorizationDependencies {
  /** Registered clients. */
  readonly clients: AgentClientRepository;
  /** The instance mode and maximum grant lifetime. */
  readonly settings: InstanceAgentSettings;
  /** The current time. */
  readonly clock: Clock;
  /** The public addresses, for the resource check. */
  readonly addresses: AgentServerAddresses;
  /** Records an attempt to connect an unknown program that has an ID page. */
  readonly requestClient: Pick<RequestAgentClientUseCase, 'execute'>;
  /** Reads an approved program's ID page again when the stored copy is old. */
  readonly refreshMetadata: Pick<RefreshClientMetadataUseCase, 'execute'>;
  /** Where the request waits for the user's decision. */
  readonly consentRequests: AgentConsentRequests;
}

/** A validated request and the id its consent page decides it under. */
export interface StartedAuthorization {
  /** The opaque id the consent page carries. */
  readonly requestId: string;
  /** What the page shows. */
  readonly request: AgentAuthorizationRequest;
}

/**
 * Validates an authorization request before any consent is shown: the instance allows agents, the
 * client is known and approved, the redirect URI matches a registered one exactly, PKCE with S256 is
 * present (for every client, confidential ones included), and the resource, scopes and authorization
 * details are well formed and within the instance's maximum lifetime. Every failure is an error result
 * the route shows as a page; nothing is ever redirected to an unverified client. An unknown program that
 * names its ID page is recorded for an administrator, and its page is not read.
 */
export class StartAuthorizationUseCase {
  /**
   * @param deps - Clients, settings, clock, public addresses, and the services for programs with an ID page.
   */
  constructor(private readonly deps: StartAuthorizationDependencies) {}

  /**
   * Validates the request and opens its consent request for the signed-in user.
   *
   * @param query - The query parameters as sent.
   * @param userId - The signed-in user who will decide, with a confirmed email address.
   * @param context - Request origin, for the audit of a request for an unknown program.
   * @returns The request id and the validated request, or the OAuth error or instance refusal to show.
   * @throws {Error} Only on a storage failure.
   */
  async execute(
    query: AuthorizationQuery,
    userId: UserId,
    context?: RequestContext,
  ): Promise<Result<StartedAuthorization, AgentOAuthError | AgentRefusedError>> {
    const off = await refuseWhileAgentsOff(this.deps.settings);
    if (off !== null) return { success: false, error: off };
    const known = query.clientId === undefined ? null : await this.deps.clients.findByClientId(query.clientId);
    const page = query.clientId === undefined ? null : ClientIdPage.parse(query.clientId);
    if (known !== null) await this.deps.refreshMetadata.execute(known);
    else if (page !== null) return this.request(page, userId, context);
    const validated = await this.validate(query);
    if (!validated.success) return validated;
    const expiresAt = new Date(this.deps.clock.now().getTime() + CONSENT_REQUEST_TTL_MS);
    const requestId = await this.deps.consentRequests.open(userId, query, expiresAt);
    return { success: true, value: { requestId, request: validated.value } };
  }

  /**
   * Records an unknown program for an administrator and tells the person so.
   *
   * @param page - The program's ID page.
   * @param userId - The person who tried to connect it.
   * @param context - Request origin.
   * @returns The refusal to show; the program cannot be connected yet.
   */
  private async request(page: ClientIdPage, userId: UserId, context?: RequestContext): Promise<Result<never, AgentOAuthError>> {
    const outcome = await this.deps.requestClient.execute({ page, userId, ...(context === undefined ? {} : { context }) });
    if (outcome !== 'limit') return { success: false, error: waitingForApproval() };
    return oauthFailure('unauthorized_client', 'Too many programs are waiting for approval. Ask an administrator to decide on them first.');
  }

  /**
   * Validates the request without opening anything; the decision runs it again on what it stored.
   *
   * @param query - The query parameters as sent.
   * @returns The validated request, or the OAuth error or instance refusal to show.
   * @throws {Error} Only on a storage failure.
   */
  async validate(query: AuthorizationQuery): Promise<Result<AgentAuthorizationRequest, AgentOAuthError | AgentRefusedError>> {
    const off = await refuseWhileAgentsOff(this.deps.settings);
    if (off !== null) return { success: false, error: off };
    const client = query.clientId === undefined ? null : await this.deps.clients.findByClientId(query.clientId);
    if (client === null) return oauthFailure('invalid_client', 'The client is unknown.');
    const unauthorized = refuseUnauthorizedClient(client, 'authorization_code');
    if (unauthorized !== null) return { success: false, error: unauthorized };
    if (query.redirectUri === undefined || !client.allowsRedirectUri(query.redirectUri)) {
      return oauthFailure('invalid_redirect_uri', 'The redirect URI is not registered for this client.');
    }
    if (query.responseType !== 'code') return oauthFailure('unsupported_response_type', 'Only the code response type exists.');
    if (query.codeChallengeMethod !== 'S256' || query.codeChallenge === undefined || !isSha256Base64url(query.codeChallenge)) {
      return oauthFailure('invalid_request', 'PKCE with code_challenge_method=S256 is required.');
    }
    if (query.state !== undefined && query.state.length > MAX_STATE_LENGTH) {
      return oauthFailure('invalid_request', 'The state is too long.');
    }
    const otherResource = refuseOtherResource(query.resource, this.deps.addresses);
    if (otherResource !== null) return { success: false, error: otherResource };
    const scopes = parseScopes(query.scope);
    if (!scopes.success) return scopes;
    const details = parseAuthorizationDetails(query.authorizationDetails);
    if (!details.success) return details;
    const now = this.deps.clock.now().getTime();
    const defaults = await this.deps.settings.defaults();
    const maxLifetimeMs = defaults.maxGrantLifetimeDays * DAY_MS;
    const requested = details.value.expiresInSeconds;
    if (requested !== null && requested * 1000 > maxLifetimeMs) {
      return oauthFailure('invalid_authorization_details', "expires_in is longer than the instance's maximum grant lifetime.");
    }
    return {
      success: true,
      value: {
        client,
        redirectUri: query.redirectUri,
        state: query.state ?? null,
        codeChallenge: query.codeChallenge,
        audience: 'MCP',
        scopes: scopes.value,
        projectIds: details.value.projectIds,
        pathPatterns: details.value.pathPatterns,
        latestExpiry: new Date(now + (requested === null ? maxLifetimeMs : requested * 1000)),
      },
    };
  }
}
