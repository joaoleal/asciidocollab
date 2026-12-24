import Fastify from 'fastify';
import type { ConnectableAgentClients } from '@asciidocollab/domain';
import { requireAuth } from '../../../../src/plugins/require-auth';
import { requireEmailVerified } from '../../../../src/plugins/require-email-verified';
import { agentConnectRoute } from '../../../../src/routes/auth/me/agent-connect';
import { decorateApp } from '../../../helpers/decorate-app';

const USER_ID = '550e8400-e29b-41d4-a716-446655440001';
const CONFIRMED = { userId: USER_ID, emailVerified: true };
const listed = jest.fn<Promise<ConnectableAgentClients>, []>();

/**
 * Builds the route behind the checks every verified-session route has.
 *
 * @param session - The caller's session.
 * @returns The ready server.
 */
async function buildTestServer(session: object = CONFIRMED) {
  const app = Fastify();
  app.addHook('onRequest', async (request) => {
    Reflect.set(request, 'session', session);
  });
  decorateApp(app, 'config', { agent: { browser: { connectPage: { rateLimitMax: 100, rateLimitWindow: 60_000 } } } });
  decorateApp(app, 'repos', { user: { findById: async () => null } });
  decorateApp(app, 'agent', {
    addresses: { issuer: 'https://docs.example.test', agentApiResource: 'https://docs.example.test/agent/v1', mcpResource: 'https://docs.example.test/mcp' },
    listConnectableClients: { execute: listed },
  });
  app.addHook('preHandler', requireAuth);
  app.addHook('preHandler', requireEmailVerified);
  await app.register(agentConnectRoute);
  await app.ready();
  return app;
}

beforeEach(() => {
  listed.mockReset();
  listed.mockResolvedValue({ enabled: true, clients: [{ clientId: 'writer-agent', name: 'Writer', identity: 'claimed' }] });
});

describe('GET /auth/me/agents/connect', () => {
  it('gives the MCP address and the approved programs', async () => {
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: '/auth/me/agents/connect' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual({
      enabled: true,
      serverUrl: 'https://docs.example.test/mcp',
      clients: [{ clientId: 'writer-agent', name: 'Writer', identity: 'claimed' }],
    });
    await app.close();
  });

  it('says so while agents are off', async () => {
    listed.mockResolvedValue({ enabled: false, clients: [] });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: '/auth/me/agents/connect' });
    expect(response.json()).toMatchObject({ enabled: false, clients: [] });
    await app.close();
  });

  it.each([
    ['nobody signed in', {}, 401],
    ['an email address not confirmed', { userId: USER_ID, emailVerified: false }, 403],
  ])('refuses %s', async (_case, session, status) => {
    const app = await buildTestServer(session);
    const response = await app.inject({ method: 'GET', url: '/auth/me/agents/connect' });
    expect(response.statusCode).toBe(status);
    expect(listed).not.toHaveBeenCalled();
    await app.close();
  });
});
