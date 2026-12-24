import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import {
  AgentClient,
  AgentClientChangedError,
  AgentClientId,
  AgentClientNotFoundError,
  AgentStateTransitionError,
  ClientPageRefusedError,
  PermissionDeniedError,
  Timestamps,
  UserId,
  ValidationError,
} from '@asciidocollab/domain';
import type { AgentClientData } from '@asciidocollab/domain';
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
const describeClient = jest.fn();
const reviewClient = jest.fn();
const approveClient = jest.fn();
const reinstateClient = jest.fn();
const suspendClient = jest.fn();
const removeClient = jest.fn();
const CLIENT_ID = '550e8400-e29b-41d4-a716-446655440021';
const UNKNOWN_CLIENT_ID = '550e8400-e29b-41d4-a716-446655440029';
const SHOWN_AT = '2026-12-01T10:00:00.000Z';

/**
 * Builds a registered client in a state.
 *
 * @param state - The client's state.
 * @param changed - Fields that differ.
 * @returns The client.
 */
function client(state: 'PENDING' | 'APPROVED' | 'SUSPENDED' | 'REMOVED' = 'APPROVED', changed: Partial<AgentClientData> = {}): AgentClient {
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
      ...changed,
    },
    new Timestamps(new Date(SHOWN_AT), new Date(SHOWN_AT)),
  );
}

/**
 * Builds the administration routes with scripted settings use cases.
 *
 * @param adminSettings - The settings change route's rate limit.
 * @param review - The review route's rate limit.
 * @returns The ready server.
 */
async function buildTestServer(adminSettings = MINUTE, review = MINUTE) {
  const app = Fastify();
  await app.register(rateLimit, { global: false });
  decorateApp(app, 'config', {
    agent: {
      browser: {
        adminSettings,
        adminClientRegister: MINUTE,
        adminClientReview: review,
        adminClientApprove: MINUTE,
        adminClientSuspend: MINUTE,
        adminClientReinstate: MINUTE,
        adminClientRemove: MINUTE,
      },
    },
  });
  decorateApp(app, 'agent', {
    getInstanceSettings: { execute: getInstanceSettings },
    updateInstanceSettings: { execute: updateInstanceSettings },
    listClients: { execute: listClients, describe: describeClient },
    registerClient: { execute: registerClient },
    reviewClient: { execute: reviewClient },
    approveClient: { execute: approveClient },
    reinstateClient: { execute: reinstateClient },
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
  describeClient.mockImplementation(async (_actor: UserId, changed: AgentClient) => ({
    success: true,
    value: { client: changed, grantCount: 3, requestedBy: null },
  }));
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
    listClients.mockResolvedValue({ success: true, value: { items: [], total: 0, nextCursor: null } });
    const app = await buildTestServer();
    const accepted = await app.inject({ method: 'GET', url: `/admin/agents/clients?cursor=${NAMED_CURSOR}` });
    expect(accepted.statusCode).toBe(200);
    expect(listClients).toHaveBeenCalledWith(expect.objectContaining({ value: ADMIN_ID }), expect.objectContaining({ cursor: NAMED_CURSOR }), expect.anything());
    const refused = await app.inject({ method: 'GET', url: '/admin/agents/clients?cursor=not%20a%20cursor' });
    expect(refused.statusCode).toBe(400);
    await app.close();
  });

  it('lists the clients with their live grant counts and the next cursor, never a secret hash', async () => {
    listClients.mockResolvedValue({ success: true, value: { items: [{ client: client(), grantCount: 3, requestedBy: null }], total: 12, nextCursor: null } });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: '/admin/agents/clients?q=writer&state=APPROVED&limit=10' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      data: [
        {
          id: CLIENT_ID,
          clientId: 'writer-agent',
          name: 'Writer',
          state: 'APPROVED',
          createdVia: 'ADMIN',
          identity: 'claimed',
          idPageHost: null,
          redirectUris: ['https://agent.example.com/cb'],
          reviewedAt: null,
          changedSinceReview: false,
          requestedBy: null,
          createdAt: SHOWN_AT,
          updatedAt: SHOWN_AT,
          grantCount: 3,
        },
      ],
      total: 12,
      nextCursor: null,
    });
    expect(listClients).toHaveBeenCalledWith(expect.objectContaining({ value: ADMIN_ID }), { q: 'writer', state: 'APPROVED', limit: 10 }, expect.anything());
    await app.close();
  });

  it('says of a program with an ID page who vouches for it, who asked, and what a review found', async () => {
    const requester = { id: UserId.create(ADMIN_ID), displayName: 'Ada' };
    const asked = client('PENDING', {
      clientId: 'https://agent.example.com/oauth/client.json',
      createdVia: 'METADATA_DOCUMENT',
      requestedByUserId: requester.id,
      reviewedAt: new Date(SHOWN_AT),
      changedSinceReview: true,
    });
    listClients.mockResolvedValue({ success: true, value: { items: [{ client: asked, grantCount: 0, requestedBy: requester }], total: 1, nextCursor: null } });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: '/admin/agents/clients' });
    expect(response.json().data[0]).toMatchObject({
      createdVia: 'METADATA_DOCUMENT',
      identity: 'verified',
      idPageHost: 'agent.example.com',
      reviewedAt: SHOWN_AT,
      changedSinceReview: true,
      requestedBy: { id: ADMIN_ID, displayName: 'Ada' },
    });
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

describe('the clients, when the use case refuses', () => {
  it.each([
    ['GET', '/admin/agents/clients', listClients, undefined],
    ['POST', '/admin/agents/clients', registerClient, { name: 'Writer', redirectUris: ['https://agent.example.com/cb'], confidential: false }],
    ['POST', `/admin/agents/clients/${CLIENT_ID}/remove`, removeClient, { updatedAt: SHOWN_AT, grantCount: 0 }],
  ] as const)('answers 403 to %s %s', async (method, url, useCase, payload) => {
    useCase.mockResolvedValue({ success: false, error: new PermissionDeniedError('Permission denied') });
    const app = await buildTestServer();
    const response = await app.inject({ method, url, payload });
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('FORBIDDEN');
    await app.close();
  });
});

describe('POST /admin/agents/clients', () => {
  const body = { name: 'Writer', redirectUris: ['https://agent.example.com/cb'], confidential: false };

  it('registers a client as the administrator and shows its secret once, uncached', async () => {
    registerClient.mockResolvedValue({ success: true, value: { client: client('APPROVED'), clientSecret: null } });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'POST', url: '/admin/agents/clients', payload: body });
    expect(response.statusCode).toBe(201);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toMatchObject({ client: { id: CLIENT_ID, grantCount: 3 }, clientSecret: null });
    expect(registerClient.mock.calls[0]?.[0]).toMatchObject({ via: 'ADMIN', name: 'Writer', grantTypes: ['authorization_code', 'refresh_token'] });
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
  { action: 'review', useCase: reviewClient, state: 'PENDING', payload: undefined },
  { action: 'approve', useCase: approveClient, state: 'APPROVED', payload: { updatedAt: SHOWN_AT } },
  { action: 'suspend', useCase: suspendClient, state: 'SUSPENDED', payload: undefined },
  { action: 'reinstate', useCase: reinstateClient, state: 'APPROVED', payload: { updatedAt: SHOWN_AT } },
] as const)('POST /admin/agents/clients/:id/$action', ({ action, useCase, state, payload }) => {
  const send = async (id = CLIENT_ID) => {
    const app = await buildTestServer();
    const response = await app.inject({ method: 'POST', url: `/admin/agents/clients/${id}/${action}`, payload });
    await app.close();
    return response;
  };

  it('changes the client and answers it as the list does, with its grant count', async () => {
    useCase.mockResolvedValue({ success: true, value: client(state) });
    const response = await send();
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ client: { id: CLIENT_ID, state, grantCount: 3 } });
    expect(useCase.mock.calls[0]?.[0].agentClientId.value).toBe(CLIENT_ID);
    expect(useCase.mock.calls[0]?.[0].actorId.value).toBe(ADMIN_ID);
  });

  it('answers 403 to someone who is not an administrator', async () => {
    mockAdministrator.allowed = false;
    const response = await send();
    expect(response.statusCode).toBe(403);
    expect(useCase).not.toHaveBeenCalled();
  });

  it('answers 403 when the use case refuses, or the rights end before the answer', async () => {
    const denied = { success: false, error: new PermissionDeniedError('Permission denied') };
    useCase.mockResolvedValue(denied);
    const refused = await send();
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error.code).toBe('FORBIDDEN');
    useCase.mockResolvedValue({ success: true, value: client(state) });
    describeClient.mockResolvedValue(denied);
    const late = await send();
    expect(late.statusCode).toBe(403);
    expect(late.json()).not.toHaveProperty('client');
  });

  it('answers 404 for an unknown client', async () => {
    useCase.mockResolvedValue({ success: false, error: new AgentClientNotFoundError() });
    const response = await send(UNKNOWN_CLIENT_ID);
    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('NOT_FOUND');
  });

  it('answers 409 when the state of the client does not allow it', async () => {
    useCase.mockResolvedValue({ success: false, error: new AgentStateTransitionError('A removed client stays removed') });
    const response = await send();
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('INVALID_STATE');
  });
});

describe.each([
  { action: 'approve', useCase: approveClient },
  { action: 'reinstate', useCase: reinstateClient },
])('POST /admin/agents/clients/:id/$action, of what was shown', ({ action, useCase }) => {
  it('passes on the version the administrator was shown, and answers 409 when the client changed since', async () => {
    useCase.mockResolvedValue({ success: false, error: new AgentClientChangedError() });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'POST', url: `/admin/agents/clients/${CLIENT_ID}/${action}`, payload: { updatedAt: SHOWN_AT } });
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('CLIENT_CHANGED');
    expect(useCase.mock.calls[0]?.[0].updatedAt).toEqual(new Date(SHOWN_AT));
    await app.close();
  });

  it.each([['no body', undefined], ['no version', {}], ['a version that is no time', { updatedAt: 'yesterday' }]])(
    'refuses the action with %s before the use case',
    async (_case, payload) => {
      const app = await buildTestServer();
      const response = await app.inject({ method: 'POST', url: `/admin/agents/clients/${CLIENT_ID}/${action}`, payload });
      expect(response.statusCode).toBe(400);
      expect(useCase).not.toHaveBeenCalled();
      await app.close();
    },
  );
});

describe('POST /admin/agents/clients/:id/review, of an ID page', () => {
  it('answers 422 with a general reason when the page cannot be used', async () => {
    const error = new ClientPageRefusedError('too_large');
    reviewClient.mockResolvedValue({ success: false, error });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'POST', url: `/admin/agents/clients/${CLIENT_ID}/review` });
    expect(response.statusCode).toBe(422);
    expect(response.json()).toEqual({ error: { code: 'client_page_refused', message: error.message } });
    await app.close();
  });

  it('has a request limit of its own', async () => {
    reviewClient.mockResolvedValue({ success: true, value: client('PENDING') });
    const app = await buildTestServer(MINUTE, { rateLimitMax: 1, rateLimitWindow: 60_000 });
    const url = `/admin/agents/clients/${CLIENT_ID}/review`;
    const first = await app.inject({ method: 'POST', url });
    const second = await app.inject({ method: 'POST', url });
    expect([first.statusCode, second.statusCode]).toEqual([200, 429]);
    expect(reviewClient).toHaveBeenCalledTimes(1);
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
