import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { AgentOAuthError, AgentRefusal, AgentRefusedError, AgentRequestsFullError } from '@asciidocollab/domain';
import type { AgentRequestView, GetAgentRequestStatusUseCase, RequestAgentClientCommand, RequestAgentClientUseCase } from '@asciidocollab/domain';
import { originCheckPlugin } from '../../../../src/plugins/origin-check';
import { requireAuth } from '../../../../src/plugins/require-auth';
import { requireEmailVerified } from '../../../../src/plugins/require-email-verified';
import { agentRequestRoutes } from '../../../../src/routes/auth/me/agent-request';
import { decorateApp } from '../../../helpers/decorate-app';

const USER_ID = '550e8400-e29b-41d4-a716-446655440001';
const PAGE = 'https://tool.example.test/client.json';
const FRONTEND = 'https://docs.example.test';
const CONFIRMED = { userId: USER_ID, emailVerified: true };
const LIMIT = { rateLimitMax: 100, rateLimitWindow: 60_000 };
const UNKNOWN: AgentRequestView = { clientId: PAGE, host: 'tool.example.test', name: null, status: 'unknown' };

const look = jest.fn<ReturnType<GetAgentRequestStatusUseCase['execute']>, [string]>();
const ask = jest.fn<ReturnType<RequestAgentClientUseCase['execute']>, [RequestAgentClientCommand]>();

/**
 * Builds the routes behind the checks every verified-session route has.
 *
 * @param options - What differs from a confirmed person well within the limits.
 * @param options.session - The caller's session.
 * @param options.limits - The two routes' own limits.
 * @returns The ready server.
 */
async function buildTestServer(options: { session?: object; limits?: { agentRequestStatus?: typeof LIMIT; agentRequest?: typeof LIMIT } } = {}) {
  const app = Fastify();
  app.addHook('onRequest', async (request) => {
    Reflect.set(request, 'session', options.session ?? CONFIRMED);
  });
  decorateApp(app, 'config', {
    api: { frontendUrl: FRONTEND },
    agent: { browser: { agentRequestStatus: LIMIT, agentRequest: LIMIT, ...options.limits } },
  });
  decorateApp(app, 'repos', { user: { findById: async () => null } });
  decorateApp(app, 'agent', { requestStatus: { execute: look }, requestClient: { execute: ask } });
  await app.register(rateLimit, { global: false });
  await app.register(originCheckPlugin);
  app.addHook('preHandler', requireAuth);
  app.addHook('preHandler', requireEmailVerified);
  await app.register(agentRequestRoutes);
  await app.ready();
  return app;
}

/** The two requests, each as the page sends it. */
const GET = { method: 'GET', url: `/auth/me/agent-request?clientId=${encodeURIComponent(PAGE)}` } as const;
const POST = { method: 'POST', url: '/auth/me/agent-request', payload: { clientId: PAGE } } as const;

beforeEach(() => {
  look.mockReset().mockResolvedValue({ success: true, value: UNKNOWN });
  ask.mockReset().mockResolvedValue({ success: true, value: { ...UNKNOWN, status: 'waiting' } });
});

describe('/auth/me/agent-request', () => {
  it('tells where a program stands, recording nothing', async () => {
    const app = await buildTestServer();
    const response = await app.inject(GET);
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual({ data: { clientId: PAGE, host: 'tool.example.test', name: null, status: 'unknown' } });
    expect(look).toHaveBeenCalledWith(PAGE);
    expect(ask).not.toHaveBeenCalled();
    await app.close();
  });

  it('asks an administrator in the name of the signed-in person', async () => {
    const app = await buildTestServer();
    const response = await app.inject(POST);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ data: { clientId: PAGE, host: 'tool.example.test', name: null, status: 'waiting' } });
    expect(ask.mock.calls[0]?.[0]).toMatchObject({ clientId: PAGE, userId: { value: USER_ID } });
    await app.close();
  });

  it('answers 429 with a plain sentence when too many requests wait', async () => {
    ask.mockResolvedValue({ success: false, error: new AgentRequestsFullError() });
    const app = await buildTestServer();
    const response = await app.inject(POST);
    expect(response.statusCode).toBe(429);
    expect(response.json()).toEqual({
      error: { code: 'agent_requests_full', message: 'Too many programs are waiting for approval. Ask an administrator to decide on them first.' },
    });
    await app.close();
  });

  it('takes only a JSON body, so a form in a document cannot ask', async () => {
    const app = await buildTestServer();
    for (const type of ['application/x-www-form-urlencoded', 'text/plain', 'multipart/form-data; boundary=x']) {
      const response = await app.inject({ ...POST, headers: { 'content-type': type }, payload: `clientId=${encodeURIComponent(PAGE)}` });
      expect(response.statusCode).toBeGreaterThanOrEqual(400);
      expect(response.statusCode).toBeLessThan(500);
    }
    expect(ask).not.toHaveBeenCalled();
    await app.close();
  });

  describe('outside a test run', () => {
    const before = process.env.NODE_ENV;
    beforeAll(() => {
      process.env.NODE_ENV = 'production';
    });
    afterAll(() => {
      process.env.NODE_ENV = before;
    });

    it('refuses to ask from another origin, and allows our own', async () => {
      const app = await buildTestServer();
      for (const origin of ['https://evil.example', 'null']) {
        const refused = await app.inject({ ...POST, headers: { origin } });
        expect(refused.statusCode).toBe(403);
      }
      expect(ask).not.toHaveBeenCalled();
      const own = await app.inject({ ...POST, headers: { origin: FRONTEND } });
      expect(own.statusCode).toBe(200);
      await app.close();
    });
  });

  describe.each([
    { request: GET, useCase: look, route: 'agentRequestStatus' },
    { request: POST, useCase: ask, route: 'agentRequest' },
  ])('$request.method', ({ request, useCase, route }) => {
    it.each([
      ['nobody signed in', {}, 401],
      ['an email address not confirmed', { userId: USER_ID, emailVerified: false }, 403],
    ])('refuses %s', async (_case, session, status) => {
      const app = await buildTestServer({ session });
      const response = await app.inject(request);
      expect(response.statusCode).toBe(status);
      expect(useCase).not.toHaveBeenCalled();
      await app.close();
    });

    it('answers 400 for an address that is not acceptable', async () => {
      useCase.mockResolvedValue({ success: false, error: new AgentOAuthError('invalid_client', 'The client is unknown.') });
      const app = await buildTestServer();
      const response = await app.inject(request);
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: { code: 'invalid_client', message: 'The client is unknown.' } });
      await app.close();
    });

    it('answers 403 while agents are off', async () => {
      useCase.mockResolvedValue({ success: false, error: new AgentRefusedError(AgentRefusal.create('instance_setting')) });
      const app = await buildTestServer();
      const response = await app.inject(request);
      expect(response.statusCode).toBe(403);
      expect(response.json().error.code).toBe('INSTANCE_SETTING');
      await app.close();
    });

    it.each([['no address', ''], ['one that is too long', `https://tool.example.test/${'a'.repeat(512)}`]])('refuses %s before the use case', async (_case, clientId) => {
      const app = await buildTestServer();
      const response = await app.inject(
        request.method === 'GET' ? { ...GET, url: `/auth/me/agent-request?clientId=${encodeURIComponent(clientId)}` } : { ...POST, payload: { clientId } },
      );
      expect(response.statusCode).toBe(400);
      expect(useCase).not.toHaveBeenCalled();
      await app.close();
    });

    it('has a limit of its own', async () => {
      const app = await buildTestServer({ limits: { [route]: { rateLimitMax: 1, rateLimitWindow: 60_000 } } });
      const first = await app.inject(request);
      const second = await app.inject(request);
      const other = await app.inject(request.method === 'GET' ? POST : GET);
      expect([first.statusCode, second.statusCode, other.statusCode]).toEqual([200, 429, 200]);
      await app.close();
    });
  });
});
