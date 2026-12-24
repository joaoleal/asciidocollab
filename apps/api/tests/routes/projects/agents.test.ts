import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { AgentGrantId, AgentGrantNotFoundError, FileNodeId, PermissionDeniedError, ProjectNotFoundError } from '@asciidocollab/domain';
import { projectAgentsRoutes } from '../../../src/routes/projects/agents';
import { decorateApp } from '../../helpers/decorate-app';
import { authenticatedAgent, GRANT_ID, PROJECT_ID } from '../agent/v1/agent-v1-server';

jest.mock('../../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _reply: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => '550e8400-e29b-41d4-a716-446655440001'),
}));

const ACTOR_ID = '550e8400-e29b-41d4-a716-446655440001';
const LIST_URL = `/projects/${PROJECT_ID}/agents`;
const DISCONNECT_URL = `/projects/${PROJECT_ID}/agents/${GRANT_ID}`;
const listProjectAgents = jest.fn();
const listActiveProjectAgents = jest.fn();
const disconnectProjectAgent = jest.fn();

const GENEROUS = { rateLimitMax: 100, rateLimitWindow: 60_000 };

/**
 * Builds the project agents routes with scripted use cases.
 *
 * @param projectAgentDisconnect - The disconnect route's rate limit.
 * @returns The ready server.
 */
async function buildTestServer(projectAgentDisconnect = GENEROUS) {
  const app = Fastify();
  await app.register(rateLimit, { global: false });
  decorateApp(app, 'config', { agent: { browser: { projectAgentDisconnect } } });
  decorateApp(app, 'agent', {
    listProjectAgents: { execute: listProjectAgents },
    listActiveProjectAgents: { execute: listActiveProjectAgents },
    disconnectProjectAgent: { execute: disconnectProjectAgent },
  });
  await app.register(projectAgentsRoutes);
  await app.ready();
  return app;
}

const { grant } = authenticatedAgent();

/** A cursor as a page hands it out: the sort key of its last row, longer than an id. */
const NAMED_CURSOR = Buffer.from(JSON.stringify([0, 'A project with a long name that a cursor carries', '550e8400-e29b-41d4-a716-446655440077'])).toString('base64url');

beforeEach(() => {
  jest.clearAllMocks();
});

describe('GET /projects/:projectId/agents', () => {
  it('hands a page’s cursor to the list as it came, and refuses one that is no cursor', async () => {
    listProjectAgents.mockResolvedValue({ success: true, value: { items: [], total: 0, next: null } });
    const app = await buildTestServer();
    const accepted = await app.inject({ method: 'GET', url: `${LIST_URL}?cursor=${NAMED_CURSOR}` });
    expect(accepted.statusCode).toBe(200);
    expect(listProjectAgents).toHaveBeenCalledWith(expect.objectContaining({ after: NAMED_CURSOR }));
    const refused = await app.inject({ method: 'GET', url: `${LIST_URL}?cursor=not%20a%20cursor` });
    expect(refused.statusCode).toBe(400);
    await app.close();
  });

  it('lists the connected agents with the actions the viewer may take on each', async () => {
    listProjectAgents.mockResolvedValue({
      success: true,
      value: { items: [{ grant, agentName: 'Writer', userName: 'Eddie', own: false, allowedActions: [] }], total: 1, next: null },
    });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: `${LIST_URL}?q=wri&state=ACTIVE&limit=10&cursor=${GRANT_ID}` });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      data: [
        {
          id: GRANT_ID,
          agentName: 'Writer',
          agentClientId: grant.agentClientId.value,
          userName: 'Eddie',
          own: false,
          state: 'ACTIVE',
          pauseReason: null,
          scopes: ['projects:read', 'files:read'],
          pathPatterns: ['docs/**'],
          expiresAt: '2027-01-01T00:00:00.000Z',
          lastUsedAt: grant.lastUsedAt.toISOString(),
          allowedActions: [],
        },
      ],
      total: 1,
      nextCursor: null,
    });
    const [input] = listProjectAgents.mock.calls[0] ?? [];
    expect(input).toMatchObject({ query: 'wri', state: 'ACTIVE', after: GRANT_ID, limit: 10 });
    expect(input.actorId.value).toBe(ACTOR_ID);
    expect(input.projectId.value).toBe(PROJECT_ID);
    await app.close();
  });

  it('refuses an unknown state filter', async () => {
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: `${LIST_URL}?state=GONE` });
    expect(response.statusCode).toBe(400);
    expect(listProjectAgents).not.toHaveBeenCalled();
    await app.close();
  });

  it('answers 403 for a non-member and 404 for a missing project', async () => {
    const app = await buildTestServer();
    listProjectAgents.mockResolvedValueOnce({ success: false, error: new PermissionDeniedError('Permission denied') });
    const forbidden = await app.inject({ method: 'GET', url: LIST_URL });
    listProjectAgents.mockResolvedValueOnce({ success: false, error: new ProjectNotFoundError(PROJECT_ID) });
    const missing = await app.inject({ method: 'GET', url: LIST_URL });
    expect([forbidden.statusCode, missing.statusCode]).toEqual([403, 404]);
    await app.close();
  });
});

describe('GET /projects/:projectId/agents?active=true', () => {
  const FILE_ID = '550e8400-e29b-41d4-a716-446655440071';
  const LAST = new Date('2026-12-20T12:00:00.000Z');
  const UNTIL = new Date('2026-12-20T12:10:00.000Z');

  it('lists the agents active now: for whom, what they do, their files, when they stop counting and what the viewer may do', async () => {
    listActiveProjectAgents.mockResolvedValue({
      success: true,
      value: {
        complete: true,
        items: [
          {
            grantId: AgentGrantId.create(GRANT_ID),
            agentName: 'Writer',
            userName: 'Eddie',
            own: true,
            state: 'ACTIVE',
            activity: 'READING',
            files: [{ fileNodeId: FileNodeId.create(FILE_ID), path: 'docs/install.adoc' }],
            lastActivityAt: LAST,
            activeUntil: UNTIL,
            allowedActions: ['pause', 'disconnect', 'activity'],
          },
        ],
      },
    });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: `${LIST_URL}?active=true` });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual({
      data: [
        {
          grantId: GRANT_ID,
          agentName: 'Writer',
          userName: 'Eddie',
          own: true,
          state: 'ACTIVE',
          activity: 'READING',
          files: [{ fileNodeId: FILE_ID, path: 'docs/install.adoc' }],
          lastActivityAt: LAST.toISOString(),
          activeUntil: UNTIL.toISOString(),
          allowedActions: ['pause', 'disconnect', 'activity'],
        },
      ],
      complete: true,
    });
    const input = listActiveProjectAgents.mock.calls[0]?.[0];
    expect([input?.actorId.value, input?.projectId.value]).toEqual([ACTOR_ID, PROJECT_ID]);
    expect(listProjectAgents).not.toHaveBeenCalled();
  });

  it('carries an agent that only listens with no last request and no end', async () => {
    listActiveProjectAgents.mockResolvedValue({
      success: true,
      value: {
        complete: false,
        items: [
          {
            grantId: AgentGrantId.create(GRANT_ID),
            agentName: 'Writer',
            userName: 'Eddie',
            own: false,
            state: 'PAUSED',
            activity: 'WAITING_APPROVAL',
            files: [],
            lastActivityAt: null,
            activeUntil: null,
            allowedActions: [],
          },
        ],
      },
    });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: `${LIST_URL}?active=true` });
    expect(response.json()).toMatchObject({ data: [{ lastActivityAt: null, activeUntil: null, state: 'PAUSED' }], complete: false });
  });

  it('answers 403 for a non-member and 404 for a missing project', async () => {
    listActiveProjectAgents.mockResolvedValueOnce({ success: false, error: new PermissionDeniedError('Permission denied') });
    listActiveProjectAgents.mockResolvedValueOnce({ success: false, error: new ProjectNotFoundError(PROJECT_ID) });
    const app = await buildTestServer();
    const refused = await app.inject({ method: 'GET', url: `${LIST_URL}?active=true` });
    const missing = await app.inject({ method: 'GET', url: `${LIST_URL}?active=true` });
    expect([refused.statusCode, missing.statusCode]).toEqual([403, 404]);
  });
});

describe('DELETE /projects/:projectId/agents/:grantId', () => {
  it('disconnects the agent from the project', async () => {
    disconnectProjectAgent.mockResolvedValue({ success: true, value: grant });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'DELETE', url: DISCONNECT_URL });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true });
    const [command] = disconnectProjectAgent.mock.calls[0] ?? [];
    expect([command.actorId.value, command.projectId.value, command.grantId.value]).toEqual([ACTOR_ID, PROJECT_ID, GRANT_ID]);
    await app.close();
  });

  it('answers 403 for a member disconnecting someone else’s agent', async () => {
    disconnectProjectAgent.mockResolvedValue({ success: false, error: new PermissionDeniedError('Permission denied') });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'DELETE', url: DISCONNECT_URL });
    expect(response.statusCode).toBe(403);
    await app.close();
  });

  it('answers 404 for an agent not connected to the project, a missing project, or a malformed id', async () => {
    const app = await buildTestServer();
    disconnectProjectAgent.mockResolvedValueOnce({ success: false, error: new AgentGrantNotFoundError() });
    const notConnected = await app.inject({ method: 'DELETE', url: DISCONNECT_URL });
    disconnectProjectAgent.mockResolvedValueOnce({ success: false, error: new ProjectNotFoundError(PROJECT_ID) });
    const missing = await app.inject({ method: 'DELETE', url: DISCONNECT_URL });
    const malformed = await app.inject({ method: 'DELETE', url: `/projects/${PROJECT_ID}/agents/not-an-id` });
    expect([notConnected.statusCode, missing.statusCode, malformed.statusCode]).toEqual([404, 404, 400]);
    await app.close();
  });

  it('answers 429 once the configured limit is spent', async () => {
    disconnectProjectAgent.mockResolvedValue({ success: true, value: grant });
    const app = await buildTestServer({ rateLimitMax: 1, rateLimitWindow: 60_000 });
    const first = await app.inject({ method: 'DELETE', url: DISCONNECT_URL });
    const second = await app.inject({ method: 'DELETE', url: DISCONNECT_URL });
    expect([first.statusCode, second.statusCode]).toEqual([200, 429]);
    await app.close();
  });
});
