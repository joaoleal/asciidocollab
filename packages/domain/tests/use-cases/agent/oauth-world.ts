/**
 * @file A complete in-memory authorization server for the OAuth use-case tests: every store is a
 * hand-written fake, and every use case is wired as the API composition root wires it.
 */
import { createHash } from 'node:crypto';
import type { AgentClientGrantType, AgentClientState } from '@asciidocollab/primitives';
import {
  AgentClient,
  AgentClientId,
  AuthenticateAgentRequestUseCase,
  DecideConsentUseCase,
  Email,
  EndAgentGrant,
  ExchangeAuthorizationCodeUseCase,
  ExchangeMcpTokenUseCase,
  GetAgentRequestStatusUseCase,
  hashCredential,
  InstanceAgentSettings,
  IssueAgentTokensUseCase,
  NotifyUsersUseCase,
  ProjectAgentPolicy,
  ProjectId,
  ProjectMember,
  RefreshAgentTokenUseCase,
  RefreshClientMetadataUseCase,
  RequestAgentClientUseCase,
  RevokeAgentTokenUseCase,
  Role,
  StartAuthorizationUseCase,
  Timestamps,
  User,
  UserId,
} from '../../../src';
import type { AgentInstanceDefaults, AgentServerAddresses, AuthorizationQuery } from '../../../src';
import { InMemoryAuditLogRepository } from '../../ports/admin/in-memory-audit-log.repository';
import { InMemorySystemSettingRepository } from '../../ports/admin/in-memory-system-setting.repository';
import { InMemoryAgentAuthorizationCodeRepository } from '../../ports/agent/in-memory-agent-authorization-code.repository';
import { InMemoryAgentClientRepository } from '../../ports/agent/in-memory-agent-client.repository';
import { InMemoryAgentConsentDecisions } from '../../ports/agent/in-memory-agent-consent-decisions';
import { InMemoryAgentConsentRequests } from '../../ports/agent/in-memory-agent-consent-requests';
import { InMemoryAgentGrantRepository } from '../../ports/agent/in-memory-agent-grant.repository';
import { InMemoryAgentTokenRepository } from '../../ports/agent/in-memory-agent-token.repository';
import { InMemoryClientMetadataFetcher } from '../../ports/agent/in-memory-client-metadata-fetcher';
import { InMemoryProjectAgentPolicyRepository } from '../../ports/agent/in-memory-project-agent-policy.repository';
import { InMemoryProjectEventPublisher } from '../../ports/events/in-memory-project-event-publisher';
import { InMemoryStreamRegistry } from '../../ports/events/in-memory-stream-registry';
import { InMemoryNotificationRepository } from '../../ports/notification/in-memory-notification.repository';
import { InMemoryProjectMemberRepository } from '../../ports/project/in-memory-project-member.repository';
import { InMemoryClock } from '../../ports/time/in-memory-clock';
import { InMemoryUserRepository } from '../../ports/user/in-memory-user.repository';
import { agentWorkWorld } from '../../services/agent-work-world';

export const NOW = new Date('2026-12-20T12:00:00.000Z');
export const USER = UserId.create('550e8400-e29b-41d4-a716-446655440001');
export const OTHER_USER = UserId.create('550e8400-e29b-41d4-a716-446655440002');
/** The instance administrator, a member of no project. */
export const ADMIN = UserId.create('550e8400-e29b-41d4-a716-446655440003');
export const PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440011');
export const SECOND_PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440012');
export const DISABLED_PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440013');
export const FOREIGN_PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440014');
export const PUBLIC_CLIENT = AgentClientId.create('550e8400-e29b-41d4-a716-446655440021');
export const CONFIDENTIAL_CLIENT = AgentClientId.create('550e8400-e29b-41d4-a716-446655440022');
export const PENDING_CLIENT = AgentClientId.create('550e8400-e29b-41d4-a716-446655440023');
export const REDIRECT_URI = 'https://agent.example.com/callback';
export const CLIENT_SECRET = 'confidential-secret-value';
export const DAY_MS = 86_400_000;
export const EXCHANGED_TOKEN_TTL_MS = 300_000;

export const ADDRESSES: AgentServerAddresses = {
  issuer: 'https://docs.example.com',
  agentApiResource: 'https://docs.example.com/agent/v1',
  mcpResource: 'https://docs.example.com/mcp',
};

export const LIFETIMES = {
  accessTokenTtlMs: 600_000,
  authorizationCodeTtlMs: 60_000,
};

const DEFAULTS: AgentInstanceDefaults = {
  readMaxBytes: 1_048_576,
  batchMaxChanges: 100,
  batchMaxBytes: 262_144,
  searchMaxResults: 200,
  editsPerDay: 2000,
  openSuggestionsPerProject: 500,
  suggestionsPerProposal: 200,
  maxGrantLifetimeDays: 90,
  idleRevokeDays: 30,
  deletionThresholdPercent: 20,
  deletionThresholdChars: 2000,
};

export const VERIFIER = 'a-pkce-code-verifier-that-is-at-least-forty-three-characters-long';
export const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');

/**
 * Builds a client.
 *
 * @param id - Its record id.
 * @param clientId - Its public id.
 * @param options - State, secret and grant types.
 * @param options.state - Its state; approved by default.
 * @param options.secret - Its secret, for a confidential client.
 * @param options.grantTypes - Its grant types; all of them by default.
 * @returns The client.
 */
export function makeClient(
  id: AgentClientId,
  clientId: string,
  options: { state?: AgentClientState; secret?: string; grantTypes?: AgentClientGrantType[] } = {},
): AgentClient {
  return AgentClient.create(
    {
      id,
      clientId,
      name: `Agent ${clientId}`,
      ownerUserId: null,
      redirectUris: [REDIRECT_URI],
      grantTypes: options.grantTypes ?? ['authorization_code', 'refresh_token'],
      secretHash: options.secret === undefined ? null : hashCredential(options.secret),
      state: options.state ?? 'APPROVED',
      createdVia: 'ADMIN',
    },
    new Timestamps(NOW, NOW),
  );
}

/**
 * The query of a valid authorization request from the public client.
 *
 * @param overrides - Parameters to replace or drop.
 * @returns The parameters.
 */
export function authorizeQuery(overrides: Partial<Record<keyof AuthorizationQuery, string | undefined>> = {}): AuthorizationQuery {
  const query: Record<string, string | undefined> = {
    responseType: 'code',
    clientId: 'public-agent',
    redirectUri: REDIRECT_URI,
    scope: 'files:read review:write',
    state: 'client-state',
    codeChallenge: CHALLENGE,
    codeChallengeMethod: 'S256',
    resource: ADDRESSES.mcpResource,
    ...overrides,
  };
  return Object.fromEntries(Object.entries(query).filter((entry): entry is [string, string] => entry[1] !== undefined));
}

/**
 * Builds the whole in-memory server with agents on, three approved or pending clients, the user a
 * member of two allowed projects and one disabled project.
 *
 * @returns Every store and use case.
 */
export async function oauthWorld() {
  const clock = new InMemoryClock(NOW);
  const clients = new InMemoryAgentClientRepository();
  const pages = new InMemoryClientMetadataFetcher();
  const users = new InMemoryUserRepository();
  await users.save(new User(ADMIN, Email.create('admin@example.com'), 'Admin', 'password-hash', [], null, null, true));
  const grants = new InMemoryAgentGrantRepository();
  const tokens = new InMemoryAgentTokenRepository();
  const codes = new InMemoryAgentAuthorizationCodeRepository();
  const consentRequests = new InMemoryAgentConsentRequests();
  const consentDecisions = new InMemoryAgentConsentDecisions();
  const policies = new InMemoryProjectAgentPolicyRepository();
  const members = new InMemoryProjectMemberRepository();
  const streams = new InMemoryStreamRegistry();
  const notifications = new InMemoryNotificationRepository();
  const auditLogs = new InMemoryAuditLogRepository();
  const settingStore = new InMemorySystemSettingRepository();
  const settings = new InstanceAgentSettings(settingStore, DEFAULTS);
  await settings.setMode('on');
  await clients.save(makeClient(PUBLIC_CLIENT, 'public-agent'));
  await clients.save(makeClient(CONFIDENTIAL_CLIENT, 'confidential-agent', { secret: CLIENT_SECRET }));
  await clients.save(makeClient(PENDING_CLIENT, 'pending-agent', { state: 'PENDING' }));
  for (const projectId of [PROJECT, SECOND_PROJECT, DISABLED_PROJECT]) {
    await members.addMember(new ProjectMember(projectId, USER, Role.create('editor')));
  }
  for (const projectId of [PROJECT, SECOND_PROJECT]) {
    await policies.save(
      ProjectAgentPolicy.defaultFor(projectId, DEFAULTS).change(
        { mode: 'ALLOWED' },
        { gitConnected: false, by: USER, at: NOW },
      ),
    );
  }
  const events = new InMemoryProjectEventPublisher();
  const { work, openSession, open } = agentWorkWorld({ streams, grants, clock });
  const endAgentGrant = new EndAgentGrant({
    grants,
    clients,
    tokens,
    work,
    events,
    notifyUsers: new NotifyUsersUseCase(notifications, clock),
    auditLogs,
    clock,
  });
  const issueTokens = new IssueAgentTokensUseCase(tokens, auditLogs, clock, LIFETIMES, ADDRESSES);
  const requestClient = new RequestAgentClientUseCase({ clients, settings, auditLogs, clock });
  const refreshMetadata = new RefreshClientMetadataUseCase({ clients, pages, auditLogs, clock });
  const startAuthorization = new StartAuthorizationUseCase({
    clients,
    settings,
    clock,
    addresses: ADDRESSES,
    refreshMetadata,
    consentRequests,
  });
  return {
    clock,
    clients,
    pages,
    users,
    requestClient,
    requestStatus: new GetAgentRequestStatusUseCase({ clients, settings }),
    refreshMetadata,
    grants,
    tokens,
    codes,
    consentRequests,
    consentDecisions,
    policies,
    members,
    streams,
    work,
    openSession,
    open,
    events,
    notifications,
    auditLogs,
    settings,
    endAgentGrant,
    issueTokens,
    startAuthorization,
    decideConsent: new DecideConsentUseCase({
      startAuthorization,
      consentRequests,
      consentDecisions,
      grants,
      policies,
      members,
      codes,
      settings,
      auditLogs,
      clock,
      addresses: ADDRESSES,
      lifetimes: LIFETIMES,
    }),
    exchangeCode: new ExchangeAuthorizationCodeUseCase({ clients, codes, grants, endAgentGrant, issueTokens, settings, clock }),
    refresh: new RefreshAgentTokenUseCase({ clients, tokens, grants, endAgentGrant, issueTokens, settings, auditLogs, clock }),
    revoke: new RevokeAgentTokenUseCase({ clients, tokens, grants, endAgentGrant, streams, auditLogs }),
    authenticate: new AuthenticateAgentRequestUseCase({ tokens, grants, clients, settings, clock }),
    exchangeMcp: new ExchangeMcpTokenUseCase({
      tokens,
      grants,
      clients,
      settings,
      auditLogs,
      clock,
      addresses: ADDRESSES,
      lifetimes: { exchangedTokenTtlMs: EXCHANGED_TOKEN_TTL_MS },
    }),
  };
}

/** The in-memory server. */
export type OAuthWorld = Awaited<ReturnType<typeof oauthWorld>>;

/**
 * Runs the code flow to its end for the public client: authorize, approve both allowed projects, exchange.
 *
 * @param world - The server.
 * @param overrides - Authorization parameters to replace.
 * @param expiresAt - When the consented grant ends; in 30 days by default.
 * @returns The issued tokens and the grant id.
 */
export async function connectedAgent(
  world: OAuthWorld,
  overrides: Partial<Record<keyof AuthorizationQuery, string | undefined>> = {},
  expiresAt: Date = new Date(NOW.getTime() + 30 * DAY_MS),
) {
  const started = await world.startAuthorization.execute(authorizeQuery(overrides), USER);
  if (!started.success) throw new Error(`authorize failed: ${started.error.message}`);
  const decided = await world.decideConsent.execute({
    requestId: started.value.requestId,
    userId: USER,
    approve: true,
    scopes: ['files:read', 'review:write'],
    projectIds: [PROJECT.value, SECOND_PROJECT.value],
    pathPatterns: [],
    expiresAt,
    allowRequestsFromEditors: false,
  });
  if (!decided.success) throw new Error(`consent failed: ${decided.error.message}`);
  const code = new URL(decided.value.redirectTo).searchParams.get('code') ?? '';
  const exchanged = await world.exchangeCode.execute({
    credentials: {
      clientId: overrides.clientId ?? 'public-agent',
      clientSecret: overrides.clientId === 'confidential-agent' ? CLIENT_SECRET : null,
    },
    code,
    redirectUri: REDIRECT_URI,
    codeVerifier: VERIFIER,
  });
  if (!exchanged.success) throw new Error(`exchange failed: ${exchanged.error.message}`);
  const [grant] = await world.grants.listForUser(USER);
  if (grant === undefined) throw new Error('no grant');
  return { tokens: exchanged.value, grant };
}
