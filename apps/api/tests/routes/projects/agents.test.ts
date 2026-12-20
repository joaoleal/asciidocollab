import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { AgentGrantNotFoundError, PermissionDeniedError, ProjectNotFoundError } from '@asciidocollab/domain';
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
    disconnectProjectAgent: { execute: disconnectProjectAgent },
  });
  await app.register(projectAgentsRoutes);
  await app.ready();
  return app;
}

const { grant } = authenticatedAgent();

beforeEach(() => {
  jest.clearAllMocks();
});

describe('GET /projects/:projectId/agents', () => {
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
