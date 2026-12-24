import Fastify from 'fastify';
import {
  AgentGrantNotFoundError,
  AgentGrantsChangedError,
  AgentItemsChangedError,
  AgentStateTransitionError,
  PermissionDeniedError,
  ProjectId,
  ReauthenticationRequiredError,
  ValidationError,
} from '@asciidocollab/domain';
import { ownAgentsRoutes } from '../../../../src/routes/auth/me/agents';
import { agentWaitingItemsRoutes } from '../../../../src/routes/auth/me/agent-waiting-items';
import { decorateApp } from '../../../helpers/decorate-app';
import { authenticatedAgent, GRANT_ID, PROJECT_ID } from '../../agent/v1/agent-v1-server';

jest.mock('../../../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _reply: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => '550e8400-e29b-41d4-a716-446655440001'),
}));

const OTHER_PROJECT_ID = '550e8400-e29b-41d4-a716-446655440098';
const MINUTE = { rateLimitMax: 100, rateLimitWindow: 60_000 };
const listOwnGrants = jest.fn();
const listOwnGrantProjects = jest.fn();
const pause = jest.fn();
const resume = jest.fn();
const revoke = jest.fn();
const revokeAll = jest.fn();
const changeAccess = jest.fn();
const listGrantable = jest.fn();
/** What the session holds. */
const session: { reauthAt?: number } = {};
const setEditorRequests = jest.fn();
const listActivity = jest.fn();
const listWaiting = jest.fn();
const declineAll = jest.fn();

/**
 * Builds the routes with scripted use cases.
 *
 * @returns The ready server.
 */
async function buildTestServer() {
  const app = Fastify();
  decorateApp(app, 'config', {
    agent: { browser: { grantPause: MINUTE, grantResume: MINUTE, grantRevoke: MINUTE, grantRevokeAll: MINUTE, grantAccess: MINUTE, grantEditorRequests: MINUTE, grantDeclineAll: MINUTE } },
  });
  decorateApp(app, 'agent', {
    listOwnGrants: { execute: listOwnGrants },
    listOwnGrantProjects: { execute: listOwnGrantProjects },
    changeOwnGrant: { pause, resume, revoke, revokeAll },
    changeAccess: { execute: changeAccess },
    listGrantableProjects: { execute: listGrantable },
    setEditorRequests: { execute: setEditorRequests },
    listAgentActivity: { execute: listActivity },
    listWaitingItems: { execute: listWaiting },
    declineAllForAgent: { execute: declineAll },
  });
  app.addHook('onRequest', async (request) => {
    Object.assign(request, { session });
  });
  await app.register(ownAgentsRoutes);
  await app.register(agentWaitingItemsRoutes);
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
  options: { method: 'GET' | 'POST' | 'PATCH' | 'PUT'; url: string; payload?: object },
): Promise<number> {
  const response = await app.inject(options);
  return response.statusCode;
}

/** A cursor as a page hands it out: the sort key of its last row, longer than an id. */
const NAMED_CURSOR = Buffer.from(JSON.stringify([0, 'A project with a long name that a cursor carries', '550e8400-e29b-41d4-a716-446655440077'])).toString('base64url');

beforeEach(() => {
  jest.clearAllMocks();
});

describe('GET /auth/me/agents', () => {
  it('lists the user’s grants with agent, scopes, paths, expiry and use', async () => {
    listOwnGrants.mockResolvedValue({ items: [{ grant, agentName: 'Writer', projectCount: 2, editsToday: 4 }], total: 1, next: null, counts: { connected: 1, revoked: 3 } });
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
          quotas: { editsPerDay: 50, openSuggestionsPerProject: 20, suggestionsPerProposal: 10 },
          updatedAt: grant.updatedAt.toISOString(),
        }),
      ],
      total: 1,
      nextCursor: null,
      counts: { connected: 1, revoked: 3 },
    });
    expect(listOwnGrants).toHaveBeenCalledWith(expect.objectContaining({ query: 'wri', state: 'ACTIVE', policy: 'ALLOWED', limit: 10 }));
    await app.close();
  });

  it('lists every grant that is still connected, paused ones included, when asked', async () => {
    listOwnGrants.mockResolvedValue({ items: [], total: 0, next: null, counts: { connected: 0, revoked: 0 } });
    const app = await buildTestServer();
    expect(await statusOf(app, { method: 'GET', url: '/auth/me/agents?state=CONNECTED' })).toBe(200);
    expect(listOwnGrants).toHaveBeenCalledWith(expect.objectContaining({ state: 'CONNECTED' }));
    await app.close();
  });

  it('refuses an unknown state filter', async () => {
    const app = await buildTestServer();
    expect(await statusOf(app, { method: 'GET', url: '/auth/me/agents?state=GONE' })).toBe(400);
    await app.close();
  });

  it('hands a page’s cursor to the list as it came, and refuses one that is no cursor', async () => {
    listOwnGrants.mockResolvedValue({ items: [], total: 0, next: null, counts: { connected: 0, revoked: 0 } });
    const app = await buildTestServer();
    expect(await statusOf(app, { method: 'GET', url: `/auth/me/agents?cursor=${NAMED_CURSOR}` })).toBe(200);
    expect(listOwnGrants).toHaveBeenCalledWith(expect.objectContaining({ after: NAMED_CURSOR }));
    expect(await statusOf(app, { method: 'GET', url: '/auth/me/agents?cursor=not%20a%20cursor' })).toBe(400);
    await app.close();
  });
});

describe('GET /auth/me/agents/:grantId/projects', () => {
  it('hands a page’s cursor to the list as it came, and refuses one that is no cursor', async () => {
    listOwnGrantProjects.mockResolvedValue({ success: true, value: { items: [], total: 0, next: null } });
    const app = await buildTestServer();
    const url = `/auth/me/agents/${GRANT_ID}/projects`;
    expect(await statusOf(app, { method: 'GET', url: `${url}?cursor=${NAMED_CURSOR}` })).toBe(200);
    expect(listOwnGrantProjects).toHaveBeenCalledWith(expect.objectContaining({ after: NAMED_CURSOR }));
    expect(await statusOf(app, { method: 'GET', url: `${url}?cursor=not%20a%20cursor` })).toBe(400);
    await app.close();
  });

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

describe('PATCH /auth/me/agents/:grantId', () => {
  const url = `/auth/me/agents/${GRANT_ID}`;

  afterEach(() => {
    delete session.reauthAt;
  });

  it('gives and takes away, and answers the grant as stored', async () => {
    changeAccess.mockResolvedValue({ success: true, value: grant });
    session.reauthAt = Date.parse('2026-12-20T12:00:00.000Z');
    const app = await buildTestServer();
    const payload = {
      addScopes: ['files:write'],
      removeScopes: ['git:read'],
      addProjects: [PROJECT_ID],
      removeProjects: [OTHER_PROJECT_ID],
      paths: ['docs/**'],
      expiresAt: '2026-12-31T00:00:00.000Z',
    };
    const response = await app.inject({ method: 'PATCH', url, payload });
    expect(response.statusCode).toBe(200);
    expect(response.json().data.id).toBe(GRANT_ID);
    expect(changeAccess).toHaveBeenCalledWith(
      expect.objectContaining({
        change: {
          addScopes: ['files:write'],
          removeScopes: ['git:read'],
          addProjectIds: [ProjectId.create(PROJECT_ID)],
          removeProjectIds: [ProjectId.create(OTHER_PROJECT_ID)],
          pathPatterns: ['docs/**'],
          expiresAt: new Date('2026-12-31T00:00:00.000Z'),
        },
        reauthenticatedAt: new Date('2026-12-20T12:00:00.000Z'),
      }),
    );
    await app.close();
  });

  it('asks for the password when the user entered none in this session', async () => {
    changeAccess.mockResolvedValue({ success: false, error: new ReauthenticationRequiredError() });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'PATCH', url, payload: { addScopes: ['files:write'] } });
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('reauth_required');
    expect(changeAccess).toHaveBeenCalledWith(expect.objectContaining({ reauthenticatedAt: null }));
    await app.close();
  });

  it.each([
    ['nothing to change', {}],
    ['an unknown member', { owner: true }],
    ['a malformed project id', { addProjects: ['550e8400-e29b-11d4-a716-446655440002'] }],
  ])('refuses %s', async (_what, payload) => {
    const app = await buildTestServer();
    expect(await statusOf(app, { method: 'PATCH', url, payload })).toBe(400);
    expect(changeAccess).not.toHaveBeenCalled();
    await app.close();
  });

  it.each([
    [400, new ValidationError('A chosen project does not allow this agent')],
    [404, new AgentGrantNotFoundError()],
    [409, new AgentStateTransitionError('revoked')],
  ])('answers %i for a refusal', async (status, error) => {
    changeAccess.mockResolvedValue({ success: false, error });
    const app = await buildTestServer();
    expect(await statusOf(app, { method: 'PATCH', url, payload: { removeScopes: ['files:read'] } })).toBe(status);
    await app.close();
  });
});

describe('GET /auth/me/agents/:grantId/available-projects', () => {
  const url = `/auth/me/agents/${GRANT_ID}/available-projects`;

  it('lists what the agent may be given and until when', async () => {
    const item = { id: ProjectId.create(PROJECT_ID), name: 'Book', role: 'owner', policyMode: 'ALLOWED', unavailable: null };
    listGrantable.mockResolvedValue({
      success: true,
      value: { items: [item], total: 1, next: null, latestExpiry: new Date('2027-03-20T12:00:00.000Z') },
    });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: `${url}?q=boo&policy=all` });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual({
      data: [{ id: PROJECT_ID, name: 'Book', role: 'owner', policyMode: 'ALLOWED', unavailable: null }],
      total: 1,
      nextCursor: null,
      latestExpiry: '2027-03-20T12:00:00.000Z',
    });
    expect(listGrantable).toHaveBeenCalledWith(expect.objectContaining({ query: 'boo', policy: 'all', after: null, limit: 50 }));
    await app.close();
  });

  it('answers another user’s agent as missing', async () => {
    listGrantable.mockResolvedValue({ success: false, error: new AgentGrantNotFoundError() });
    const app = await buildTestServer();
    expect(await statusOf(app, { method: 'GET', url })).toBe(404);
    await app.close();
  });
});

describe('PUT /auth/me/agents/:grantId/editor-requests', () => {
  const url = `/auth/me/agents/${GRANT_ID}/editor-requests`;

  it.each([true, false])('switches requests from other editors (%s) and answers the grant as stored', async (allowed) => {
    setEditorRequests.mockResolvedValue({ success: true, value: grant });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'PUT', url, payload: { allowed } });
    expect(response.statusCode).toBe(200);
    expect(response.json().data.id).toBe(GRANT_ID);
    expect(setEditorRequests).toHaveBeenCalledWith(expect.objectContaining({ grantId: grant.id, allowed }));
    await app.close();
  });

  it('refuses a body that does not say which', async () => {
    const app = await buildTestServer();
    expect(await statusOf(app, { method: 'PUT', url, payload: {} })).toBe(400);
    expect(setEditorRequests).not.toHaveBeenCalled();
    await app.close();
  });

  it.each([
    [404, new AgentGrantNotFoundError()],
    [409, new AgentStateTransitionError('revoked')],
  ])('answers %i for a refusal', async (status, error) => {
    setEditorRequests.mockResolvedValue({ success: false, error });
    const app = await buildTestServer();
    expect(await statusOf(app, { method: 'PUT', url, payload: { allowed: true } })).toBe(status);
    await app.close();
  });
});

describe('GET /auth/me/agents/:grantId/activity', () => {
  const url = `/auth/me/agents/${GRANT_ID}/activity`;
  const until = new Date('2026-12-20T12:00:00.000Z');

  it('answers a page and goes on from its cursor', async () => {
    const at = new Date('2026-12-20T11:00:00.000Z');
    const entry = { id: 'e1', action: 'agent.read', at, by: 'agent', projectId: ProjectId.create(PROJECT_ID), projectName: 'Book', operation: 'file', path: 'a.adoc', request: null, reason: null };
    listActivity.mockResolvedValue({
      success: true,
      value: { items: [entry], total: 80, next: { page: 2, until }, now: [], mostOpenSuggestions: { projectName: 'Book', count: 3 } },
    });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body).toEqual({
      data: [{ id: 'e1', action: 'agent.read', at: at.toISOString(), by: 'agent', projectName: 'Book', operation: 'file', path: 'a.adoc', request: null, reason: null }],
      total: 80,
      nextCursor: expect.any(String),
      now: [],
      mostOpenSuggestions: { projectName: 'Book', count: 3 },
    });
    expect(listActivity).toHaveBeenLastCalledWith(expect.objectContaining({ after: null, limit: 50, changesOnly: false }));
    expect(await statusOf(app, { method: 'GET', url: `${url}?cursor=${body.nextCursor}` })).toBe(200);
    expect(listActivity).toHaveBeenLastCalledWith(expect.objectContaining({ after: { page: 2, until } }));
    expect(await statusOf(app, { method: 'GET', url: `${url}?show=changes` })).toBe(200);
    expect(listActivity).toHaveBeenLastCalledWith(expect.objectContaining({ changesOnly: true }));
    expect(await statusOf(app, { method: 'GET', url: `${url}?show=some` })).toBe(400);
    await app.close();
  });

  it('refuses a malformed cursor and answers another user’s grant with 404', async () => {
    listActivity.mockResolvedValue({ success: false, error: new AgentGrantNotFoundError() });
    const app = await buildTestServer();
    expect(await statusOf(app, { method: 'GET', url: `${url}?cursor=0_1` })).toBe(400);
    expect(await statusOf(app, { method: 'GET', url })).toBe(404);
    await app.close();
  });
});

describe('everything an agent has waiting', () => {
  const ITEM_ID = '550e8400-e29b-41d4-a716-446655440555';
  const updatedAt = '2026-12-20T11:00:00.000Z';
  const waitingUrl = `/auth/me/agents/${GRANT_ID}/waiting`;
  const declineUrl = `/auth/me/agents/${GRANT_ID}/decline-all`;
  const payload = { items: [{ id: ITEM_ID, kind: 'suggestion', updatedAt }] };

  it('lists it with versions, for every project or for one', async () => {
    const item = { id: ITEM_ID, kind: 'suggestion', projectName: 'Book', filePath: 'a.adoc', line: 3, operation: 'REPLACE', before: 'a', after: 'b' };
    listWaiting.mockResolvedValue({
      success: true,
      value: { agentName: 'Writer', userName: 'Ada', items: [{ ...item, updatedAt: new Date(updatedAt) }], total: 1 },
    });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: waitingUrl });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ agentName: 'Writer', userName: 'Ada', data: [{ ...item, updatedAt }], total: 1 });
    expect(listWaiting).toHaveBeenLastCalledWith(expect.objectContaining({ projectId: null }));
    await app.inject({ method: 'GET', url: `${waitingUrl}?projectId=${PROJECT_ID}` });
    expect(listWaiting).toHaveBeenLastCalledWith(expect.objectContaining({ projectId: ProjectId.create(PROJECT_ID) }));
    await app.close();
  });

  it('declines exactly the list sent', async () => {
    declineAll.mockResolvedValue({ success: true, value: { suggestions: 1, pendingActions: 0 } });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'POST', url: declineUrl, payload: { ...payload, projectId: PROJECT_ID } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ suggestions: 1, pendingActions: 0 });
    expect(declineAll).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: ProjectId.create(PROJECT_ID),
        items: [{ id: ITEM_ID, kind: 'suggestion', updatedAt: new Date(updatedAt) }],
      }),
    );
    await app.close();
  });

  it.each([
    [403, new PermissionDeniedError(), 'FORBIDDEN'],
    [404, new AgentGrantNotFoundError(), 'NOT_FOUND'],
    [409, new AgentItemsChangedError(), 'ITEMS_CHANGED'],
  ])('answers %i for a refusal', async (status, error, code) => {
    declineAll.mockResolvedValue({ success: false, error });
    listWaiting.mockResolvedValue({ success: false, error });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'POST', url: declineUrl, payload });
    expect(response.statusCode).toBe(status);
    expect(response.json().error.code).toBe(code);
    expect(await statusOf(app, { method: 'GET', url: waitingUrl })).toBe(status);
    await app.close();
  });

  it.each([
    ['an empty list', { items: [] }],
    ['a malformed item id', { items: [{ ...payload.items[0], id: '550e8400-e29b-11d4-a716-446655440555' }] }],
    ['a malformed project id', { ...payload, projectId: '550e8400-e29b-11d4-a716-446655440002' }],
  ])('refuses %s', async (_what, body) => {
    const app = await buildTestServer();
    expect(await statusOf(app, { method: 'POST', url: declineUrl, payload: body })).toBe(400);
    expect(declineAll).not.toHaveBeenCalled();
    await app.close();
  });
});
