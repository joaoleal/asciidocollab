import Fastify from 'fastify';
import type { FastifyInstance, RouteOptions } from 'fastify';
import {
  AgentClient,
  AgentClientId,
  AgentGrant,
  AgentGrantId,
  AgentRefusal,
  AgentRefusedError,
  AgentRequestRefusedError,
  ProjectId,
  Timestamps,
  InvalidAgentTokenError,
  UserId,
} from '@asciidocollab/domain';
import type { AgentAuthenticationError, AuthenticatedAgent, Result } from '@asciidocollab/domain';
import { AGENT_INTERNAL_SECRET_HEADER } from '@asciidocollab/shared';
import type { AgentApiFamily, AgentRateLimit } from '../../../../src/config/schema-agent';
import { FailedAuthenticationLimiter } from '../../../../src/plugins/agent-rate-limit';
import { notFoundHandler } from '../../../../src/plugins/error-handler';
import { fileTreeEventBusPlugin } from '../../../../src/plugins/file-tree-event-bus';
import { agentV1Routes } from '../../../../src/routes/agent/v1';
import { decorateApp } from '../../../helpers/decorate-app';

export const ISSUER = 'https://docs.example.test';
export const PROJECT_ID = '550e8400-e29b-41d4-a716-446655440011';
export const OTHER_PROJECT_ID = '550e8400-e29b-41d4-a716-446655440012';
export const FILE_ID = '550e8400-e29b-41d4-a716-446655440051';
export const GRANT_ID = '550e8400-e29b-41d4-a716-446655440031';
export const VALID_TOKEN = 'good-token';
/** A token of a paused grant. */
export const PAUSED_TOKEN = 'paused-token';
/** The secret the MCP server proves itself with. */
export const INTERNAL_SECRET = 's'.repeat(40);
const MINUTE = 60_000;

/** What the MCP server adds to every call. */
export const MCP_SERVER_HEADERS = { [AGENT_INTERNAL_SECRET_HEADER]: INTERNAL_SECRET };

/** Headers of a call the MCP server makes for an authenticated agent. */
export const AGENT_HEADERS = { ...MCP_SERVER_HEADERS, authorization: `Bearer ${VALID_TOKEN}` };

/** The use cases a route test scripts. */
export interface ReadStubs {
  listProjects: jest.Mock;
  getProject: jest.Mock;
  listFiles: jest.Mock;
  readFile: jest.Mock;
  outline: jest.Mock;
  search: jest.Mock;
  openStream: jest.Mock;
  recheckStream: jest.Mock;
  authorizeStreamEvent: jest.Mock;
  unregisterStream: jest.Mock;
  createProposal: jest.Mock;
  replaceSuggestion: jest.Mock;
  withdrawSuggestions: jest.Mock;
  listReviewItems: jest.Mock;
  listSuggestionDecisions: jest.Mock;
  replyAsAgent: jest.Mock;
  editFile: jest.Mock;
  getPendingAction: jest.Mock;
  openEditSession: jest.Mock;
  updateEditSession: jest.Mock;
  closeEditSession: jest.Mock;
  reportChanges: jest.Mock;
  readFileChanges: jest.Mock;
  listFilePresence: jest.Mock;
  createFile: jest.Mock;
  uploadFile: jest.Mock;
  stageAsset: jest.Mock;
  replaceBinary: jest.Mock;
  deleteFile: jest.Mock;
  moveFile: jest.Mock;
  gitStatus: jest.Mock;
  gitLog: jest.Mock;
  gitDiff: jest.Mock;
  commitForAgent: jest.Mock;
  requestPush: jest.Mock;
}

/** A built server and the stubs behind it. */
export interface AgentV1Server {
  app: FastifyInstance;
  stubs: ReadStubs;
  /** Every route registered, as Fastify announced it. */
  routes: RouteOptions[];
}

/**
 * Sets every rate-limit family to one allowance.
 *
 * @param max - Requests allowed per minute.
 * @returns The per-family limits.
 */
function each(max: number): Record<AgentApiFamily, AgentRateLimit> {
  const limit = { rateLimitMax: max, rateLimitWindow: MINUTE };
  return { read: limit, search: limit, write: limit, upload: limit, events: limit };
}

/**
 * The grant the stand-in authentication returns: two projects, every read scope, a docs path pattern.
 *
 * @returns The authenticated agent.
 */
export function authenticatedAgent(): AuthenticatedAgent {
  const at = new Date('2026-12-01T10:00:00Z');
  const clientId = AgentClientId.create('550e8400-e29b-41d4-a716-446655440021');
  const grant = AgentGrant.create(
    {
      id: AgentGrantId.create(GRANT_ID),
      userId: UserId.create('550e8400-e29b-41d4-a716-446655440001'),
      agentClientId: clientId,
      scopes: ['projects:read', 'files:read'],
      pathPatterns: ['docs/**'],
      allowRequestsFromEditors: false,
      expiresAt: new Date('2027-01-01T00:00:00Z'),
      lastUsedAt: at,
      state: 'ACTIVE',
      pauseReason: null,
      pausedAt: null,
      revokedReason: null,
      quotas: { editsPerDay: 50, openSuggestionsPerProject: 20, suggestionsPerProposal: 10 },
      projects: [
        { projectId: ProjectId.create(PROJECT_ID), removedAt: null, removedReason: null },
        { projectId: ProjectId.create(OTHER_PROJECT_ID), removedAt: null, removedReason: null },
      ],
    },
    new Timestamps(at, at),
  );
  const client = AgentClient.create(
    {
      id: clientId,
      clientId: 'writer-agent',
      name: 'Writer',
      ownerUserId: null,
      redirectUris: ['https://agent.example.com/cb'],
      grantTypes: ['authorization_code'],
      secretHash: null,
      state: 'APPROVED',
      createdVia: 'ADMIN',
    },
    new Timestamps(at, at),
  );
  return {
    principal: { grantId: grant.id },
    grant,
    client,
    via: 'mcp',
    token: { id: 'stream-token', expiresAt: new Date(at.getTime() + 3_600_000), subjectTokenId: null },
  };
}

/** The refusal a missing or out-of-grant resource gets. */
export function notInGrant(): { success: false; error: AgentRefusedError } {
  return { success: false, error: new AgentRefusedError(AgentRefusal.notInGrant()) };
}

/** A refusal for the role, the 403 a route answers when the user's role is too low. */
export function refusedForRole(): { success: false; error: AgentRefusedError } {
  return { success: false, error: new AgentRefusedError(AgentRefusal.create('role')) };
}

/** Allowances a test tightens; generous by default. */
export interface AgentV1Limits {
  /** Requests per family per grant in a minute. */
  perGrant?: number;
  /** Failed authentications per address in a minute. */
  failedAuthentication?: number;
  /** The instance's upload limit, in bytes. */
  uploadMaxBytes?: number;
  /** The configured service secret; empty for none. */
  internalSecret?: string;
}

/**
 * Builds the agent interface with stand-in authentication and scripted use cases.
 *
 * @param limits - Allowances to tighten.
 * @returns The ready server and the stubs to script.
 */
export async function buildAgentV1Server(limits: AgentV1Limits = {}): Promise<AgentV1Server> {
  const app = Fastify({ logger: false });
  app.setNotFoundHandler(notFoundHandler);
  const agent = authenticatedAgent();
  const stubs: ReadStubs = {
    listProjects: jest.fn(),
    getProject: jest.fn(),
    listFiles: jest.fn(),
    readFile: jest.fn(),
    outline: jest.fn(),
    search: jest.fn(),
    openStream: jest.fn(),
    recheckStream: jest.fn(),
    authorizeStreamEvent: jest.fn(),
    unregisterStream: jest.fn(),
    createProposal: jest.fn(),
    replaceSuggestion: jest.fn(),
    withdrawSuggestions: jest.fn(),
    listReviewItems: jest.fn(),
    listSuggestionDecisions: jest.fn(),
    replyAsAgent: jest.fn(),
    editFile: jest.fn(),
    getPendingAction: jest.fn(),
    openEditSession: jest.fn(),
    updateEditSession: jest.fn(),
    closeEditSession: jest.fn(),
    reportChanges: jest.fn().mockResolvedValue(null),
    readFileChanges: jest.fn(),
    listFilePresence: jest.fn(),
    createFile: jest.fn(),
    uploadFile: jest.fn(),
    stageAsset: jest.fn(),
    replaceBinary: jest.fn(),
    deleteFile: jest.fn(),
    moveFile: jest.fn(),
    gitStatus: jest.fn(),
    gitLog: jest.fn(),
    gitDiff: jest.fn(),
    commitForAgent: jest.fn(),
    requestPush: jest.fn(),
  };
  decorateApp(app, 'config', {
    agent: { internalSecret: limits.internalSecret ?? INTERNAL_SECRET, api: each(limits.perGrant ?? 1000), apiPerClient: each(1000), streams: { perGrantCap: 4, maxAgeMs: 7_200_000, recheckPeriodMs: 30_000 } },
    storage: { maxUploadSizeBytes: limits.uploadMaxBytes ?? 10_485_760 },
  });
  decorateApp(app, 'agent', {
    addresses: { issuer: ISSUER, agentApiResource: `${ISSUER}/agent/v1`, mcpResource: `${ISSUER}/mcp` },
    clock: { now: () => new Date('2026-12-10T10:00:00Z') },
    failedAuthentication: new FailedAuthenticationLimiter({ rateLimitMax: limits.failedAuthentication ?? 1000, rateLimitWindow: MINUTE }),
    settings: {
      defaults: async () => ({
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
      }),
    },
    usage: { usedOn: async () => 3 },
    authenticate: {
      execute: async (command: { accessToken: string }): Promise<Result<AuthenticatedAgent, AgentAuthenticationError>> => {
        switch (command.accessToken) {
          case VALID_TOKEN: {
            return { success: true, value: agent };
          }
          case PAUSED_TOKEN: {
            const refusal = AgentRefusal.create('grant_state');
            return { success: false, error: new AgentRequestRefusedError(refusal, agent.grant.id, agent.client.id) };
          }
          default: {
            return { success: false, error: new InvalidAgentTokenError() };
          }
        }
      },
    },
    listProjects: { execute: stubs.listProjects },
    getProject: { execute: stubs.getProject },
    listFiles: { execute: stubs.listFiles },
    readFile: { execute: stubs.readFile },
    outline: { execute: stubs.outline },
    search: { execute: stubs.search },
    openStream: { execute: stubs.openStream },
    recheckStream: { execute: stubs.recheckStream },
    authorizeStreamEvent: { execute: stubs.authorizeStreamEvent },
    createProposal: { execute: stubs.createProposal },
    replaceSuggestion: { execute: stubs.replaceSuggestion },
    withdrawSuggestions: { execute: stubs.withdrawSuggestions },
    listReviewItems: { execute: stubs.listReviewItems },
    listSuggestionDecisions: { execute: stubs.listSuggestionDecisions },
    replyAsAgent: { execute: stubs.replyAsAgent },
    editFile: { execute: stubs.editFile },
    getPendingAction: { execute: stubs.getPendingAction },
    openEditSession: { execute: stubs.openEditSession },
    updateEditSession: { execute: stubs.updateEditSession },
    closeEditSession: { execute: stubs.closeEditSession },
    reportChanges: { execute: stubs.reportChanges },
    readFileChanges: { execute: stubs.readFileChanges },
    listFilePresence: { execute: stubs.listFilePresence },
    createFile: { execute: stubs.createFile },
    uploadFile: { execute: stubs.uploadFile },
    stageAsset: { execute: stubs.stageAsset },
    replaceBinary: { execute: stubs.replaceBinary },
    deleteFile: { execute: stubs.deleteFile },
    moveFile: { execute: stubs.moveFile },
    gitStatus: { execute: stubs.gitStatus },
    gitLog: { execute: stubs.gitLog },
    gitDiff: { execute: stubs.gitDiff },
    commitForAgent: { execute: stubs.commitForAgent },
    requestPush: { execute: stubs.requestPush },
    countOpenSuggestions: async () => 4,
    streams: { unregister: stubs.unregisterStream },
  });
  await app.register(fileTreeEventBusPlugin);
  const routes: RouteOptions[] = [];
  app.addHook('onRoute', (route) => {
    routes.push(route);
  });
  await app.register(agentV1Routes);
  await app.ready();
  return { app, stubs, routes };
}
