import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { PermissionDeniedError, ValidationError } from '@asciidocollab/domain';
import { adminAgentsRoute } from '../../../src/routes/admin/agents';
import { decorateApp } from '../../helpers/decorate-app';

jest.mock('../../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _reply: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => '550e8400-e29b-41d4-a716-446655440001'),
}));

jest.mock('../../../src/plugins/require-admin', () => ({
  requireAdmin: jest.fn((_request: unknown, _reply: unknown, done: () => void) => done()),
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
  });
  await app.register(adminAgentsRoute);
  await app.ready();
  return app;
}

beforeEach(() => {
  jest.clearAllMocks();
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
