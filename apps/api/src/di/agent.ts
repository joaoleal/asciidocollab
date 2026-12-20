import { randomBytes } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import pino from 'pino';
import {
  ApproveAgentClientUseCase,
  AuthenticateAgentRequestUseCase,
  DecideConsentUseCase,
  DpopProofCheck,
  EndAgentGrant,
  ExchangeAuthorizationCodeUseCase,
  InstanceAgentSettings,
  IntrospectAgentTokenUseCase,
  IssueAgentTokensUseCase,
  ListAgentClientsUseCase,
  NotifyUsersUseCase,
  PollDeviceTokenUseCase,
  RefreshAgentTokenUseCase,
  RegisterAgentClientUseCase,
  RemoveAgentClientUseCase,
  RevokeAgentTokenUseCase,
  StartAuthorizationUseCase,
  StartDeviceAuthorizationUseCase,
  SuspendAgentClientUseCase,
  SweepAgentCredentialsUseCase,
  SweepAgentGrantsUseCase,
  VerifyUserCodeUseCase,
} from '@asciidocollab/domain';
import type {
  AgentClientRepository,
  AgentCredentialLifetimes,
  AgentGrantRepository,
  AgentServerAddresses,
  AgentUsageRepository,
  AuditLogRepository,
  Clock,
  Logger,
  ProjectMemberRepository,
  StreamRegistry,
  SystemSettingRepository,
} from '@asciidocollab/domain';
import {
  HmacDpopNonceIssuer,
  JoseDpopProofVerifier,
  PrismaAgentAuthorizationCodeRepository,
  PrismaAgentClientRepository,
  PrismaAgentDeviceAuthorizationRepository,
  PrismaAgentGrantRepository,
  PrismaAgentTokenRepository,
  PrismaAgentUsageRepository,
  PrismaDeviceCodeAttemptRepository,
  PrismaDpopReplayCache,
  PrismaNotificationRepository,
  PrismaProjectAgentPolicyRepository,
  SignedAgentConsentRequests,
  SystemClock,
} from '@asciidocollab/infrastructure';
import { FailedAuthenticationLimiter } from '../plugins/agent-rate-limit';
import type { getConfig } from '../config';

const pinoLogger = pino({ name: 'agent-container' });

/** The agent use cases' sink for failures after the fact (an audit write, a notice), on pino. */
const logger: Logger = {
  warn: (message, meta) => pinoLogger.warn(meta ?? {}, message),
};

/**
 * The authorization server and agent services of this API process, built once at startup: the stores
 * the agent routes read, the DPoP rule, the one path that ends grants, and every OAuth use case.
 */
export interface AgentContainer {
  /** The public addresses: issuer, the two resources and the device page, all from the configured URL. */
  readonly addresses: AgentServerAddresses;
  /** Credential lifetimes from configuration. */
  readonly lifetimes: AgentCredentialLifetimes;
  /** The time source every agent use case shares. */
  readonly clock: Clock;
  /** Registered agent clients. */
  readonly clients: AgentClientRepository;
  /** Grants. */
  readonly grants: AgentGrantRepository;
  /** Applied-write counters, for the `Agent-Quota` header. */
  readonly usage: AgentUsageRepository;
  /** Instance agent settings. */
  readonly settings: InstanceAgentSettings;
  /** The DPoP proof rule: verifier, nonces and replay cache. */
  readonly dpop: DpopProofCheck;
  /** The one path that revokes or pauses a grant. */
  readonly endAgentGrant: EndAgentGrant;
  /** Failed agent authentications per address, shared by the token endpoint and the agent interface. */
  readonly failedAuthentication: FailedAuthenticationLimiter;
  /** Validates an authorization request and opens its consent request. */
  readonly startAuthorization: StartAuthorizationUseCase;
  /** Records the user's consent decision. */
  readonly decideConsent: DecideConsentUseCase;
  /** Exchanges an authorization code. */
  readonly exchangeCode: ExchangeAuthorizationCodeUseCase;
  /** Starts the device flow. */
  readonly startDevice: StartDeviceAuthorizationUseCase;
  /** Checks a typed device user code. */
  readonly verifyUserCode: VerifyUserCodeUseCase;
  /** Answers a device client's poll. */
  readonly pollDevice: PollDeviceTokenUseCase;
  /** Renews tokens. */
  readonly refresh: RefreshAgentTokenUseCase;
  /** Revokes a token. */
  readonly revoke: RevokeAgentTokenUseCase;
  /** Answers an introspection. */
  readonly introspect: IntrospectAgentTokenUseCase;
  /** Authenticates an agent request. */
  readonly authenticate: AuthenticateAgentRequestUseCase;
  /** Registers a client. */
  readonly registerClient: RegisterAgentClientUseCase;
  /** Approves or reinstates a client. */
  readonly approveClient: ApproveAgentClientUseCase;
  /** Suspends a client. */
  readonly suspendClient: SuspendAgentClientUseCase;
  /** Removes a client and revokes its grants. */
  readonly removeClient: RemoveAgentClientUseCase;
  /** Lists clients for administrators. */
  readonly listClients: ListAgentClientsUseCase;
  /** Deletes expired credential rows. */
  readonly sweepCredentials: SweepAgentCredentialsUseCase;
  /** Expires, idles out and resumes grants. */
  readonly sweepGrants: SweepAgentGrantsUseCase;
}

/** What the agent container is built from. */
export interface CreateAgentContainerInput {
  /** The application configuration. */
  readonly config: ReturnType<typeof getConfig>;
  /** The database. */
  readonly prisma: PrismaClient;
  /** This process's open agent streams. */
  readonly streams: StreamRegistry;
  /** The audit log. */
  readonly auditLogs: AuditLogRepository;
  /** Project memberships, for consent. */
  readonly members: ProjectMemberRepository;
  /** Instance settings storage. */
  readonly systemSettings: SystemSettingRepository;
}

/**
 * Derives the public addresses from the configured public base URL; request headers never play a part.
 *
 * @param frontendUrl - `ASCIIDOCOLLAB_API_FRONTEND_URL`.
 * @returns The issuer, the agent interface and MCP resources, and the device page.
 */
export function agentServerAddresses(frontendUrl: string): AgentServerAddresses {
  let issuer = frontendUrl;
  while (issuer.endsWith('/')) issuer = issuer.slice(0, -1);
  return {
    issuer,
    agentApiResource: `${issuer}/agent/v1`,
    mcpResource: `${issuer}/mcp`,
    verificationUri: `${issuer}/device`,
  };
}

/**
 * Reads the agent secret: the configured one, or outside production a random one for this process
 * (configuration refuses to start production without it, since processes must share it).
 *
 * @param configured - `ASCIIDOCOLLAB_AGENT_NONCE_SECRET`, possibly empty.
 * @returns At least 32 bytes of secret.
 */
function agentSecret(configured: string): string | Buffer {
  if (configured !== '') return configured;
  pinoLogger.warn('ASCIIDOCOLLAB_AGENT_NONCE_SECRET is not set; using a random secret for this process only');
  return randomBytes(32);
}

/**
 * Builds the agent container.
 *
 * @param input - Configuration, database, streams and the shared repositories.
 * @returns The container decorated as `app.agent`.
 */
export function createAgentContainer(input: CreateAgentContainerInput): AgentContainer {
  const { config, prisma, streams, auditLogs, members } = input;
  const clock = new SystemClock();
  const addresses = agentServerAddresses(config.api.frontendUrl);
  const lifetimes: AgentCredentialLifetimes = {
    accessTokenTtlMs: config.agent.tokens.accessTokenTtlMs,
    authorizationCodeTtlMs: config.agent.tokens.authorizationCodeTtlMs,
    deviceCodeTtlMs: config.agent.tokens.deviceCodeTtlMs,
    devicePollIntervalSeconds: config.agent.tokens.devicePollIntervalSeconds,
  };
  const secret = agentSecret(config.agent.nonceSecret);
  const clients = new PrismaAgentClientRepository(prisma);
  const grants = new PrismaAgentGrantRepository(prisma);
  const tokens = new PrismaAgentTokenRepository(prisma);
  const codes = new PrismaAgentAuthorizationCodeRepository(prisma);
  const devices = new PrismaAgentDeviceAuthorizationRepository(prisma);
  const attempts = new PrismaDeviceCodeAttemptRepository(prisma);
  const replays = new PrismaDpopReplayCache(prisma);
  const policies = new PrismaProjectAgentPolicyRepository(prisma);
  const consentRequests = new SignedAgentConsentRequests(secret);
  const settings = new InstanceAgentSettings(input.systemSettings, config.agent.defaults);
  const endAgentGrant = new EndAgentGrant({
    grants,
    clients,
    tokens,
    streams,
    notifyUsers: new NotifyUsersUseCase(new PrismaNotificationRepository(prisma), clock),
    auditLogs,
    clock,
    logger,
  });
  const dpop = new DpopProofCheck({
    verifier: new JoseDpopProofVerifier(),
    nonces: new HmacDpopNonceIssuer(secret),
    replays,
    clock,
  });
  const issueTokens = new IssueAgentTokensUseCase(tokens, auditLogs, clock, lifetimes, addresses, logger);
  const startAuthorization = new StartAuthorizationUseCase({ clients, settings, clock, addresses, consentRequests });
  const manage = { clients, grants, endAgentGrant, streams, auditLogs, clock, logger };
  return {
    addresses,
    lifetimes,
    clock,
    clients,
    grants,
    usage: new PrismaAgentUsageRepository(prisma),
    settings,
    dpop,
    endAgentGrant,
    failedAuthentication: new FailedAuthenticationLimiter(config.agent.failedAuthentication),
    startAuthorization,
    decideConsent: new DecideConsentUseCase({
      startAuthorization,
      consentRequests,
      devices,
      clients,
      grants,
      policies,
      members,
      codes,
      settings,
      endAgentGrant,
      auditLogs,
      clock,
      addresses,
      lifetimes,
      logger,
    }),
    exchangeCode: new ExchangeAuthorizationCodeUseCase({ clients, codes, grants, endAgentGrant, issueTokens, settings, clock }),
    startDevice: new StartDeviceAuthorizationUseCase({ clients, devices, settings, clock, addresses, lifetimes }),
    verifyUserCode: new VerifyUserCodeUseCase({ devices, clients, attempts, consentRequests, clock }),
    pollDevice: new PollDeviceTokenUseCase({ clients, devices, grants, issueTokens, settings, clock }),
    refresh: new RefreshAgentTokenUseCase({ clients, tokens, grants, endAgentGrant, issueTokens, settings, auditLogs, clock, logger }),
    revoke: new RevokeAgentTokenUseCase({ clients, tokens, grants, endAgentGrant, auditLogs, logger }),
    introspect: new IntrospectAgentTokenUseCase({ clients, tokens, grants, settings, auditLogs, clock, addresses, logger }),
    authenticate: new AuthenticateAgentRequestUseCase({ tokens, grants, clients, dpop, endAgentGrant, clock }),
    registerClient: new RegisterAgentClientUseCase({ clients, settings, auditLogs, clock, logger }),
    approveClient: new ApproveAgentClientUseCase(manage),
    suspendClient: new SuspendAgentClientUseCase(manage),
    removeClient: new RemoveAgentClientUseCase(manage),
    listClients: new ListAgentClientsUseCase(clients, grants),
    sweepCredentials: new SweepAgentCredentialsUseCase({ codes, devices, attempts, replays, tokens, clock }),
    sweepGrants: new SweepAgentGrantsUseCase({ grants, endAgentGrant, settings, auditLogs, clock, logger }),
  };
}
