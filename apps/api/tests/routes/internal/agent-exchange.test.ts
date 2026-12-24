import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { AgentOAuthError, AgentRefusal, AgentRefusedError, InvalidAgentTokenError, UserId } from '@asciidocollab/domain';
import { notFoundHandler } from '../../../src/plugins/error-handler';
import { FailedAuthenticationLimiter } from '../../../src/plugins/agent-rate-limit';
import { agentExchangeRoute } from '../../../src/routes/internal/agent-exchange';
import { decorateApp } from '../../helpers/decorate-app';

const URL_PATH = '/internal/agent/exchange';
const SECRET = 's'.repeat(40);
const MCP_SERVER = '172.16.103.3';
const ASSISTANT = '203.0.113.1';
const PERSON = '550e8400-e29b-41d4-a716-446655440001';
const exchange = jest.fn();

/**
 * Builds the route behind a real failure counter that locks an address out after two failures.
 *
 * @param options - What differs from a working setup.
 * @param options.secret - The configured secret; empty for none.
 * @param options.requests - Requests one address may make in a minute.
 * @returns The ready server.
 */
async function buildTestServer({ secret = SECRET, requests = 100 }: { secret?: string; requests?: number } = {}) {
  const app = Fastify();
  app.setNotFoundHandler(notFoundHandler);
  await app.register(rateLimit, { global: false });
  decorateApp(app, 'config', { agent: { internalSecret: secret, oauth: { exchange: { rateLimitMax: requests, rateLimitWindow: 60_000 } } } });
  decorateApp(app, 'agent', {
    failedAuthentication: new FailedAuthenticationLimiter({ rateLimitMax: 2, rateLimitWindow: 60_000 }, Date.now, [MCP_SERVER]),
    exchangeMcp: { execute: exchange },
  });
  await app.register(agentExchangeRoute);
  await app.ready();
  return app;
}

type Server = Awaited<ReturnType<typeof buildTestServer>>;

/**
 * Sends an exchange as the MCP server does.
 *
 * @param app - The server.
 * @param assistant - The assistant's address it forwards.
 * @param from - The address the request connects from.
 * @returns The response.
 */
async function send(app: Server, assistant = ASSISTANT, from = MCP_SERVER) {
  return app.inject({
    method: 'POST',
    url: URL_PATH,
    remoteAddress: from,
    headers: { 'x-agent-internal-secret': SECRET, 'x-forwarded-for': assistant },
    payload: { token: 'mcp-token' },
  });
}

/**
 * Sends several exchanges in turn.
 *
 * @param app - The server.
 * @param assistants - The address each names.
 * @param from - The address they connect from.
 * @returns Their status codes.
 */
async function statuses(app: Server, assistants: readonly string[], from = MCP_SERVER): Promise<number[]> {
  const answered: number[] = [];
  for (const assistant of assistants) {
    const response = await send(app, assistant, from);
    answered.push(response.statusCode);
  }
  return answered;
}

let app: Server;

beforeEach(async () => {
  exchange.mockReset();
  exchange.mockResolvedValue({ success: true, value: { accessToken: 'internal-token', expiresIn: 300, personId: UserId.create(PERSON) } });
  app = await buildTestServer();
});

afterEach(async () => {
  await app.close();
});

describe('POST /internal/agent/exchange', () => {
  it('gives the MCP server a token for the agent interface, never cached, recorded for the assistant it forwards', async () => {
    const response = await send(app);
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual({ accessToken: 'internal-token', expiresIn: 300, personId: PERSON });
    expect(exchange).toHaveBeenCalledWith({ token: 'mcp-token', context: expect.objectContaining({ ipAddress: ASSISTANT }) });
  });

  it.each([
    ['no secret', {}],
    ['a wrong secret', { 'x-agent-internal-secret': `${SECRET.slice(1)}x` }],
    ['a shorter secret', { 'x-agent-internal-secret': 's' }],
  ])('answers a caller with %s as an unknown route, before it looks at the body', async (_case, headers) => {
    const type = { 'content-type': 'application/json' };
    const unknown = await app.inject({ method: 'POST', url: '/internal/nothing', headers: { ...headers, ...type }, payload: '{}' });
    const response = await app.inject({ method: 'POST', url: URL_PATH, headers: { ...headers, ...type }, payload: '{ not json' });
    expect(response.statusCode).toBe(404);
    expect(response.body).toBe(unknown.body);
    expect({ ...response.headers, date: '' }).toEqual({ ...unknown.headers, date: '' });
    expect(exchange).not.toHaveBeenCalled();
  });

  it('answers nobody while no secret is configured', async () => {
    const unconfigured = await buildTestServer({ secret: '' });
    const empty = await unconfigured.inject({ method: 'POST', url: URL_PATH, headers: { 'x-agent-internal-secret': '' }, payload: { token: 't' } });
    const set = await send(unconfigured);
    await unconfigured.close();
    expect([empty.statusCode, set.statusCode]).toEqual([404, 404]);
  });

  it.each([['no token', {}], ['an empty token', { token: '' }], ['another member', { token: 't', extra: 1 }]])('refuses a body with %s', async (_case, payload) => {
    const response = await app.inject({ method: 'POST', url: URL_PATH, headers: { 'x-agent-internal-secret': SECRET }, payload });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: 'invalid_request' });
    expect(exchange).not.toHaveBeenCalled();
  });

  it('counts a refused token for the assistant the MCP server names, so one cannot lock out the rest', async () => {
    exchange.mockResolvedValue({ success: false, error: new InvalidAgentTokenError() });
    const refused = await send(app);
    expect(refused.json()).toEqual({ error: 'invalid_token' });
    expect(refused.statusCode).toBe(401);
    expect(await statuses(app, [ASSISTANT, ASSISTANT, '203.0.113.2'])).toEqual([401, 429, 401]);
    const locked = await send(app);
    expect(Number(locked.headers['retry-after'])).toBeGreaterThan(0);
    expect(exchange).toHaveBeenCalledTimes(3);
  });

  it('counts the refused tokens of one IPv6 customer together', async () => {
    exchange.mockResolvedValue({ success: false, error: new InvalidAgentTokenError() });
    expect(await statuses(app, ['2001:db8:1:2::1', '2001:db8:1:2::2', '2001:db8:1:2::3', '2001:db8:1:3::1'])).toEqual([401, 401, 429, 401]);
    expect(exchange.mock.calls[1]?.[0].context.ipAddress).toBe('2001:db8:1:2::2');
  });

  it('counts the requests of one IPv6 customer together', async () => {
    const strict = await buildTestServer({ requests: 1 });
    const answered = await statuses(strict, ['2001:db8:1:2::1', '2001:db8:1:2::2', '2001:db8:1:3::1']);
    await strict.close();
    expect(answered).toEqual([200, 429, 200]);
  });

  it('believes the forwarded address only from a configured MCP server', async () => {
    exchange.mockResolvedValue({ success: false, error: new InvalidAgentTokenError() });
    expect(await statuses(app, ['203.0.113.1', '203.0.113.2', '203.0.113.3'], '172.16.103.9')).toEqual([401, 401, 429]);
  });

  it('counts the request limit for each assistant as well', async () => {
    const strict = await buildTestServer({ requests: 1 });
    const answered = await statuses(strict, [ASSISTANT, ASSISTANT, '203.0.113.2']);
    await strict.close();
    expect(answered).toEqual([200, 429, 200]);
  });

  it.each([
    ['a paused grant', new AgentOAuthError('temporarily_unavailable', 'The grant is paused.'), 503, 'temporarily_unavailable'],
    ['agents turned off', new AgentRefusedError(AgentRefusal.create('instance_setting')), 403, 'access_denied'],
  ])('answers %s without counting a failure', async (_case, error, status, code) => {
    exchange.mockResolvedValue({ success: false, error });
    const response = await send(app);
    expect(response.json()).toMatchObject({ error: code });
    expect(await statuses(app, [ASSISTANT, ASSISTANT, ASSISTANT])).toEqual([status, status, status]);
  });
});
