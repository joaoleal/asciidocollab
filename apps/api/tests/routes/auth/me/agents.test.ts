import Fastify from 'fastify';
import {
  AgentGrantNotFoundError,
  AgentGrantsChangedError,
  AgentStateTransitionError,
  ProjectId,
} from '@asciidocollab/domain';
import { ownAgentsRoutes } from '../../../../src/routes/auth/me/agents';
import { decorateApp } from '../../../helpers/decorate-app';
import { authenticatedAgent, GRANT_ID, PROJECT_ID } from '../../agent/v1/agent-v1-server';

jest.mock('../../../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _reply: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => '550e8400-e29b-41d4-a716-446655440001'),
}));

const MINUTE = { rateLimitMax: 100, rateLimitWindow: 60_000 };
const listOwnGrants = jest.fn();
const listOwnGrantProjects = jest.fn();
const pause = jest.fn();
const resume = jest.fn();
const revoke = jest.fn();
const revokeAll = jest.fn();

/**
 * Builds the routes with scripted use cases.
 *
 * @returns The ready server.
 */
async function buildTestServer() {
  const app = Fastify();
  decorateApp(app, 'config', {
    agent: { browser: { grantPause: MINUTE, grantResume: MINUTE, grantRevoke: MINUTE, grantRevokeAll: MINUTE } },
  });
  decorateApp(app, 'agent', {
    listOwnGrants: { execute: listOwnGrants },
    listOwnGrantProjects: { execute: listOwnGrantProjects },
    changeOwnGrant: { pause, resume, revoke, revokeAll },
  });
  await app.register(ownAgentsRoutes);
  await app.ready();
  return app;
}

const { grant } = authenticatedAgent();

/**
 * Sends a request and keeps only the status.
 *
 * @param app - The server.
 * @param options - The request.
 * @param options.method - The HTTP method.
 * @param options.url - The path and query.
 * @param options.payload - The JSON body, if any.
 * @returns The status code.
 */
async function statusOf(
  app: Awaited<ReturnType<typeof buildTestServer>>,
  options: { method: 'GET' | 'POST'; url: string; payload?: object },
): Promise<number> {
  const response = await app.inject(options);
  return response.statusCode;
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('GET /auth/me/agents', () => {
  it('lists the user’s grants with agent, scopes, paths, expiry and use', async () => {
    listOwnGrants.mockResolvedValue({ items: [{ grant, agentName: 'Writer', projectCount: 2, editsToday: 4 }], total: 1, next: null });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: '/auth/me/agents?q=wri&state=ACTIVE&policy=ALLOWED&limit=10' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      data: [
        expect.objectContaining({
          id: GRANT_ID,
          agentName: 'Writer',
          state: 'ACTIVE',
          scopes: ['projects:read', 'files:read'],
          pathPatterns: ['docs/**'],
          expiresAt: '2027-01-01T00:00:00.000Z',
          projectCount: 2,
          editsToday: 4,
          updatedAt: grant.updatedAt.toISOString(),
        }),
      ],
      total: 1,
      nextCursor: null,
    });
    expect(listOwnGrants).toHaveBeenCalledWith(expect.objectContaining({ query: 'wri', state: 'ACTIVE', policy: 'ALLOWED', limit: 10 }));
    await app.close();
  });

  it('refuses an unknown state filter', async () => {
    const app = await buildTestServer();
    expect(await statusOf(app, { method: 'GET', url: '/auth/me/agents?state=GONE' })).toBe(400);
    await app.close();
  });
});

describe('GET /auth/me/agents/:grantId/projects', () => {
  it('pages the grant’s projects', async () => {
    listOwnGrantProjects.mockResolvedValue({
      success: true,
      value: { items: [{ id: ProjectId.create(PROJECT_ID), name: 'Book', removedAt: null }], total: 1, next: null },
    });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: `/auth/me/agents/${GRANT_ID}/projects?q=bo` });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ data: [{ id: PROJECT_ID, name: 'Book', removedAt: null }], total: 1, nextCursor: null });
    expect(listOwnGrantProjects).toHaveBeenLastCalledWith(expect.objectContaining({ query: 'bo', coverage: 'all' }));
    await app.close();
  });

  it('passes the coverage filter and refuses an unknown one', async () => {
    listOwnGrantProjects.mockResolvedValue({ success: true, value: { items: [], total: 0, next: null } });
    const app = await buildTestServer();
    expect(await statusOf(app, { method: 'GET', url: `/auth/me/agents/${GRANT_ID}/projects?coverage=removed` })).toBe(200);
    expect(listOwnGrantProjects).toHaveBeenLastCalledWith(expect.objectContaining({ coverage: 'removed' }));
    expect(await statusOf(app, { method: 'GET', url: `/auth/me/agents/${GRANT_ID}/projects?coverage=gone` })).toBe(400);
    await app.close();
  });

  it('answers another user’s grant with 404', async () => {
    listOwnGrantProjects.mockResolvedValue({ success: false, error: new AgentGrantNotFoundError() });
    const app = await buildTestServer();
    expect(await statusOf(app, { method: 'GET', url: `/auth/me/agents/${GRANT_ID}/projects` })).toBe(404);
    await app.close();
  });
});

describe('POST /auth/me/agents/:grantId/pause|resume|revoke', () => {
  it.each([
    ['pause', pause],
    ['resume', resume],
    ['revoke', revoke],
  ])('%s answers the changed grant', async (action, mock) => {
    mock.mockResolvedValue({ success: true, value: grant });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'POST', url: `/auth/me/agents/${GRANT_ID}/${action}` });
    expect(response.statusCode).toBe(200);
    expect(response.json().data.id).toBe(GRANT_ID);
    await app.close();
  });

  it('answers 404 for a grant that is not the user’s', async () => {
    revoke.mockResolvedValue({ success: false, error: new AgentGrantNotFoundError() });
    const app = await buildTestServer();
    expect(await statusOf(app, { method: 'POST', url: `/auth/me/agents/${GRANT_ID}/revoke` })).toBe(404);
    await app.close();
  });

  it('answers 409 when the grant is not in a state that allows the change', async () => {
    resume.mockResolvedValue({ success: false, error: new AgentStateTransitionError('active') });
    const app = await buildTestServer();
    expect(await statusOf(app, { method: 'POST', url: `/auth/me/agents/${GRANT_ID}/resume` })).toBe(409);
    await app.close();
  });

  it('refuses a malformed grant id', async () => {
    const app = await buildTestServer();
    expect(await statusOf(app, { method: 'POST', url: '/auth/me/agents/nope/pause' })).toBe(400);
    expect(pause).not.toHaveBeenCalled();
    await app.close();
  });
});

describe('POST /auth/me/agents/revoke-all', () => {
  it('revokes exactly what was shown', async () => {
    revokeAll.mockResolvedValue({ success: true, value: [grant] });
    const app = await buildTestServer();
    const shown = { grants: [{ id: GRANT_ID, updatedAt: grant.updatedAt.toISOString() }] };
    const response = await app.inject({ method: 'POST', url: '/auth/me/agents/revoke-all', payload: shown });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ data: { revoked: 1 } });
    expect(revokeAll).toHaveBeenCalledWith(
      expect.objectContaining({ value: '550e8400-e29b-41d4-a716-446655440001' }),
      [{ id: GRANT_ID, updatedAt: grant.updatedAt }],
      expect.anything(),
    );
    await app.close();
  });

  it('answers 409 when the live grants differ from the list shown', async () => {
    revokeAll.mockResolvedValue({ success: false, error: new AgentGrantsChangedError() });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'POST', url: '/auth/me/agents/revoke-all', payload: { grants: [] } });
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('GRANTS_CHANGED');
    await app.close();
  });

  it('refuses a body without the list', async () => {
    const app = await buildTestServer();
    expect(await statusOf(app, { method: 'POST', url: '/auth/me/agents/revoke-all', payload: {} })).toBe(400);
    await app.close();
  });
});
