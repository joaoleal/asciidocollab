import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import {
  AgentClient,
  AgentClientChangedError,
  AgentClientId,
  AgentClientNotFoundError,
  AgentStateTransitionError,
  PermissionDeniedError,
  Timestamps,
  ValidationError,
} from '@asciidocollab/domain';
import { adminAgentsRoute } from '../../../src/routes/admin/agents';
import { decorateApp } from '../../helpers/decorate-app';

jest.mock('../../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _reply: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => '550e8400-e29b-41d4-a716-446655440001'),
}));

/** Whether the stubbed administrator check lets the request through; a test turns it off for the 403. */
const mockAdministrator = { allowed: true };

jest.mock('../../../src/plugins/require-admin', () => ({
  requireAdmin: jest.fn(
    (_request: unknown, reply: { status: (code: number) => { send: (body: unknown) => void } }, done: () => void) => {
      if (mockAdministrator.allowed) {
        done();
        return;
      }
      reply.status(403).send({ error: { code: 'PERMISSION_DENIED', message: 'Administrator access required' } });
    },
  ),
}));

const ADMIN_ID = '550e8400-e29b-41d4-a716-446655440001';
const MINUTE = { rateLimitMax: 100, rateLimitWindow: 60_000 };
const DEFAULTS = {
  readMaxBytes: 1_048_576,
  batchMaxChanges: 50,
  batchMaxBytes: 1_048_576,
  searchMaxResults: 100,
  editsPerDay: 200,
  openSuggestionsPerProject: 100,
  suggestionsPerProposal: 50,
  maxGrantLifetimeDays: 90,
  idleRevokeDays: 30,
  deletionThresholdPercent: 30,
  deletionThresholdChars: 4000,
};
const getInstanceSettings = jest.fn();
const updateInstanceSettings = jest.fn();
const listClients = jest.fn();
const registerClient = jest.fn();
const approveClient = jest.fn();
const suspendClient = jest.fn();
const removeClient = jest.fn();
const CLIENT_ID = '550e8400-e29b-41d4-a716-446655440021';
const UNKNOWN_CLIENT_ID = '550e8400-e29b-41d4-a716-446655440029';
const SHOWN_AT = '2026-12-01T10:00:00.000Z';

/**
 * Builds a registered client in a state.
 *
 * @param state - The client's state.
 * @returns The client.
 */
function client(state: 'PENDING' | 'APPROVED' | 'SUSPENDED' | 'REMOVED' = 'APPROVED'): AgentClient {
  return AgentClient.create(
    {
      id: AgentClientId.create(CLIENT_ID),
      clientId: 'writer-agent',
      name: 'Writer',
      ownerUserId: null,
      redirectUris: ['https://agent.example.com/cb'],
      grantTypes: ['authorization_code'],
      secretHash: null,
      state,
      createdVia: 'ADMIN',
    },
    new Timestamps(new Date(SHOWN_AT), new Date(SHOWN_AT)),
  );
}

/**
 * Builds the administration routes with scripted settings use cases.
 *
 * @param adminSettings - The settings change route's rate limit.
 * @returns The ready server.
 */
async function buildTestServer(adminSettings = MINUTE) {
  const app = Fastify();
  await app.register(rateLimit, { global: false });
  decorateApp(app, 'config', {
    agent: {
      browser: {
        adminSettings,
        adminClientRegister: MINUTE,
        adminClientApprove: MINUTE,
        adminClientSuspend: MINUTE,
        adminClientRemove: MINUTE,
      },
    },
  });
  decorateApp(app, 'agent', {
    getInstanceSettings: { execute: getInstanceSettings },
    updateInstanceSettings: { execute: updateInstanceSettings },
    listClients: { execute: listClients },
    registerClient: { execute: registerClient },
    approveClient: { execute: approveClient },
    suspendClient: { execute: suspendClient },
    removeClient: { execute: removeClient },
  });
  await app.register(adminAgentsRoute);
  await app.ready();
  return app;
}

/** A cursor as a page hands it out: the sort key of its last row, longer than an id. */
const NAMED_CURSOR = Buffer.from(JSON.stringify([0, 'A project with a long name that a cursor carries', '550e8400-e29b-41d4-a716-446655440077'])).toString('base64url');

beforeEach(() => {
  jest.clearAllMocks();
  mockAdministrator.allowed = true;
});

describe('GET /admin/agents/settings', () => {
  it('shows an administrator the mode, self-registration and the limits', async () => {
    getInstanceSettings.mockResolvedValue({ success: true, value: { mode: 'off', clientSelfRegistration: false, defaults: DEFAULTS } });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: '/admin/agents/settings' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual({ mode: 'off', clientSelfRegistration: false, defaults: DEFAULTS });
    expect(getInstanceSettings.mock.calls[0]?.[0].value).toBe(ADMIN_ID);
    await app.close();
  });

  it('answers 403 when the use case refuses', async () => {
    getInstanceSettings.mockResolvedValue({ success: false, error: new PermissionDeniedError('Permission denied') });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: '/admin/agents/settings' });
    expect(response.statusCode).toBe(403);
    await app.close();
  });
});

describe('PATCH /admin/agents/settings', () => {
  it('changes only what the body names', async () => {
    updateInstanceSettings.mockResolvedValue({ success: true, value: { mode: 'on', clientSelfRegistration: false, defaults: DEFAULTS } });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'PATCH', url: '/admin/agents/settings', payload: { mode: 'on', defaults: { editsPerDay: 50 } } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ mode: 'on' });
    expect(updateInstanceSettings.mock.calls[0]?.[1]).toEqual({ mode: 'on', defaults: { editsPerDay: 50 } });
    await app.close();
  });

  it.each([
    ['an unknown mode', { mode: 'sometimes' }],
    ['an unknown limit', { defaults: { tokensPerDay: 5 } }],
    ['a fractional limit', { defaults: { editsPerDay: 1.5 } }],
    ['an unknown field', { approveEveryone: true }],
  ])('refuses %s without calling the use case', async (_case, payload) => {
    const app = await buildTestServer();
    const response = await app.inject({ method: 'PATCH', url: '/admin/agents/settings', payload });
    expect(response.statusCode).toBe(400);
    expect(updateInstanceSettings).not.toHaveBeenCalled();
    await app.close();
  });

  it('answers 400 when the domain finds a limit out of range', async () => {
    updateInstanceSettings.mockRejectedValue(new ValidationError('deletionThresholdPercent must be 1 to 100'));
    const app = await buildTestServer();
    const response = await app.inject({ method: 'PATCH', url: '/admin/agents/settings', payload: { defaults: { deletionThresholdPercent: 101 } } });
    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it('answers 403 when the use case refuses', async () => {
    updateInstanceSettings.mockResolvedValue({ success: false, error: new PermissionDeniedError('Permission denied') });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'PATCH', url: '/admin/agents/settings', payload: { mode: 'on' } });
    expect(response.statusCode).toBe(403);
    await app.close();
  });

  it('answers 429 once the configured limit is spent', async () => {
    updateInstanceSettings.mockResolvedValue({ success: true, value: { mode: 'on', clientSelfRegistration: false, defaults: DEFAULTS } });
    const app = await buildTestServer({ rateLimitMax: 1, rateLimitWindow: 60_000 });
    const first = await app.inject({ method: 'PATCH', url: '/admin/agents/settings', payload: { mode: 'on' } });
    const second = await app.inject({ method: 'PATCH', url: '/admin/agents/settings', payload: { mode: 'on' } });
    expect([first.statusCode, second.statusCode]).toEqual([200, 429]);
    await app.close();
  });
});

describe('GET /admin/agents/clients', () => {
  it('hands a page’s cursor to the list as it came, and refuses one that is no cursor', async () => {
    listClients.mockResolvedValue({ items: [], nextCursor: null });
    const app = await buildTestServer();
    const accepted = await app.inject({ method: 'GET', url: `/admin/agents/clients?cursor=${NAMED_CURSOR}` });
    expect(accepted.statusCode).toBe(200);
    expect(listClients).toHaveBeenCalledWith(expect.objectContaining({ cursor: NAMED_CURSOR }));
    const refused = await app.inject({ method: 'GET', url: '/admin/agents/clients?cursor=not%20a%20cursor' });
    expect(refused.statusCode).toBe(400);
    await app.close();
  });

  it('lists the clients with their live grant counts and the next cursor, never a secret hash', async () => {
    listClients.mockResolvedValue({ items: [{ client: client(), grantCount: 3 }], nextCursor: null });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: '/admin/agents/clients?q=writer&state=APPROVED&limit=10' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      items: [
        {
          id: CLIENT_ID,
          clientId: 'writer-agent',
          name: 'Writer',
          state: 'APPROVED',
          redirectUris: ['https://agent.example.com/cb'],
          grantTypes: ['authorization_code'],
          confidential: false,
          createdVia: 'ADMIN',
          createdAt: SHOWN_AT,
          updatedAt: SHOWN_AT,
          grantCount: 3,
        },
      ],
      nextCursor: null,
    });
    expect(listClients).toHaveBeenCalledWith({ q: 'writer', state: 'APPROVED', limit: 10 });
    await app.close();
  });

  it('answers 403 to someone who is not an administrator, without listing', async () => {
    mockAdministrator.allowed = false;
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: '/admin/agents/clients' });
    expect(response.statusCode).toBe(403);
    expect(listClients).not.toHaveBeenCalled();
    await app.close();
  });
});

describe('POST /admin/agents/clients', () => {
  const body = { name: 'Writer', redirectUris: ['https://agent.example.com/cb'], grantTypes: ['authorization_code'], confidential: false };

  it('registers a client as the administrator and shows its secret once, uncached', async () => {
    registerClient.mockResolvedValue({ success: true, value: { client: client('APPROVED'), clientSecret: null } });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'POST', url: '/admin/agents/clients', payload: body });
    expect(response.statusCode).toBe(201);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toMatchObject({ client: { id: CLIENT_ID, grantCount: 0 }, clientSecret: null });
    expect(registerClient.mock.calls[0]?.[0]).toMatchObject({ via: 'ADMIN', name: 'Writer' });
    expect(registerClient.mock.calls[0]?.[0].actorId.value).toBe(ADMIN_ID);
    await app.close();
  });

  it('answers 403 to someone who is not an administrator, registering nothing', async () => {
    mockAdministrator.allowed = false;
    const app = await buildTestServer();
    const response = await app.inject({ method: 'POST', url: '/admin/agents/clients', payload: body });
    expect(response.statusCode).toBe(403);
    expect(registerClient).not.toHaveBeenCalled();
    await app.close();
  });

  it('drops a field the body does not declare, so it never reaches the use case', async () => {
    registerClient.mockResolvedValue({ success: true, value: { client: client('APPROVED'), clientSecret: null } });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'POST', url: '/admin/agents/clients', payload: { ...body, state: 'APPROVED' } });
    expect(response.statusCode).toBe(201);
    expect(registerClient.mock.calls[0]?.[0]).not.toHaveProperty('state');
    await app.close();
  });

  it('refuses a body without a required field before the use case', async () => {
    const app = await buildTestServer();
    const response = await app.inject({ method: 'POST', url: '/admin/agents/clients', payload: { name: 'Writer' } });
    expect(response.statusCode).toBe(400);
    expect(registerClient).not.toHaveBeenCalled();
    await app.close();
  });
});

describe.each([
  ['approve', approveClient],
  ['suspend', suspendClient],
])('POST /admin/agents/clients/:id/%s', (action, useCase) => {
  it('changes the client and answers it', async () => {
    useCase.mockResolvedValue({ success: true, value: client(action === 'approve' ? 'APPROVED' : 'SUSPENDED') });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'POST', url: `/admin/agents/clients/${CLIENT_ID}/${action}` });
    expect(response.statusCode).toBe(200);
    expect(response.json().client.state).toBe(action === 'approve' ? 'APPROVED' : 'SUSPENDED');
    expect(useCase.mock.calls[0]?.[0].agentClientId.value).toBe(CLIENT_ID);
    await app.close();
  });

  it('answers 403 to someone who is not an administrator', async () => {
    mockAdministrator.allowed = false;
    const app = await buildTestServer();
    const response = await app.inject({ method: 'POST', url: `/admin/agents/clients/${CLIENT_ID}/${action}` });
    expect(response.statusCode).toBe(403);
    expect(useCase).not.toHaveBeenCalled();
    await app.close();
  });

  it('answers 404 for an unknown client', async () => {
    useCase.mockResolvedValue({ success: false, error: new AgentClientNotFoundError() });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'POST', url: `/admin/agents/clients/${UNKNOWN_CLIENT_ID}/${action}` });
    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('NOT_FOUND');
    await app.close();
  });

  it('answers 409 when the client cannot move to that state', async () => {
    useCase.mockResolvedValue({ success: false, error: new AgentStateTransitionError('A removed client stays removed') });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'POST', url: `/admin/agents/clients/${CLIENT_ID}/${action}` });
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('INVALID_STATE');
    await app.close();
  });
});

describe('POST /admin/agents/clients/:id/remove', () => {
  const shown = { updatedAt: SHOWN_AT, grantCount: 2 };

  it('removes the client with what the administrator was shown', async () => {
    removeClient.mockResolvedValue({ success: true, value: client('REMOVED') });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'POST', url: `/admin/agents/clients/${CLIENT_ID}/remove`, payload: shown });
    expect(response.statusCode).toBe(200);
    expect(response.json().client.state).toBe('REMOVED');
    const command = removeClient.mock.calls[0]?.[0];
    expect([command?.agentClientId.value, command?.updatedAt, command?.grantCount]).toEqual([CLIENT_ID, new Date(SHOWN_AT), 2]);
    await app.close();
  });

  it('answers 409 when the client or its live grant count changed since it was shown', async () => {
    removeClient.mockResolvedValue({ success: false, error: new AgentClientChangedError() });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'POST', url: `/admin/agents/clients/${CLIENT_ID}/remove`, payload: shown });
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('CLIENT_CHANGED');
    await app.close();
  });

  it('answers 404 for an unknown client', async () => {
    removeClient.mockResolvedValue({ success: false, error: new AgentClientNotFoundError() });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'POST', url: `/admin/agents/clients/${UNKNOWN_CLIENT_ID}/remove`, payload: shown });
    expect(response.statusCode).toBe(404);
    await app.close();
  });

  it('answers 403 to someone who is not an administrator, removing nothing', async () => {
    mockAdministrator.allowed = false;
    const app = await buildTestServer();
    const response = await app.inject({ method: 'POST', url: `/admin/agents/clients/${CLIENT_ID}/remove`, payload: shown });
    expect(response.statusCode).toBe(403);
    expect(removeClient).not.toHaveBeenCalled();
    await app.close();
  });

  it.each([
    ['without the grant count shown', { updatedAt: SHOWN_AT }],
    ['with a time that is not a timestamp', { updatedAt: 'yesterday', grantCount: 2 }],
    ['with a negative grant count', { updatedAt: SHOWN_AT, grantCount: -1 }],
  ])('refuses a removal %s before the use case', async (_case, payload) => {
    const app = await buildTestServer();
    const response = await app.inject({ method: 'POST', url: `/admin/agents/clients/${CLIENT_ID}/remove`, payload });
    expect(response.statusCode).toBe(400);
    expect(removeClient).not.toHaveBeenCalled();
    await app.close();
  });
});
