import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { AgentOAuthError, AgentRefusal, AgentRefusedError } from '@asciidocollab/domain';
import type { AgentOAuthErrorCode } from '@asciidocollab/domain';
import { FailedAuthenticationLimiter } from '../../../src/plugins/agent-rate-limit';
import { installOAuthFormParser } from '../../../src/routes/oauth/oauth-http';
import { oauthTokenRoute } from '../../../src/routes/oauth/token';
import { DEVICE_CODE_GRANT } from '../../../src/routes/oauth/well-known';
import { decorateApp } from '../../helpers/decorate-app';

const LIMIT = { rateLimitMax: 2, rateLimitWindow: 60_000 };
const FORM = { 'content-type': 'application/x-www-form-urlencoded', dpop: 'a-proof' };

/**
 * Builds a token endpoint whose use cases all answer `failure`, behind a real failure counter.
 *
 * @param failure - What every grant type's use case answers.
 * @returns The app and the counter.
 */
async function tokenEndpoint(
  failure: AgentOAuthError | AgentRefusedError,
  options: { mcpServers?: string[]; tokenLimit?: number } = {},
) {
  const app = Fastify();
  await app.register(rateLimit, { global: false });
  const failedAuthentication = new FailedAuthenticationLimiter(LIMIT, Date.now, options.mcpServers ?? []);
  const answer = jest.fn().mockResolvedValue({ success: false, error: failure });
  decorateApp(app, 'config', { agent: { oauth: { token: { rateLimitMax: options.tokenLimit ?? 100, rateLimitWindow: 60_000 } } } });
  decorateApp(app, 'agent', {
    addresses: { issuer: 'https://docs.example.test', agentApiResource: '', mcpResource: '', verificationUri: '' },
    dpop: {
      check: jest.fn().mockResolvedValue({ success: true, value: { jkt: 'thumbprint' } }),
      currentNonce: async () => 'next-nonce',
    },
    failedAuthentication,
    exchangeCode: { execute: answer },
    refresh: { execute: answer },
    pollDevice: { execute: answer },
    exchangeMcp: { execute: answer },
  });
  installOAuthFormParser(app);
  await app.register(oauthTokenRoute);
  await app.ready();
  return { app, failedAuthentication };
}

/**
 * Sends one token request.
 *
 * @param app - The endpoint.
 * @param grantType - The `grant_type` to send.
 * @returns The response.
 */
async function send(app: Awaited<ReturnType<typeof tokenEndpoint>>['app'], grantType: string) {
  return app.inject({ method: 'POST', url: '/oauth/token', headers: FORM, payload: `grant_type=${encodeURIComponent(grantType)}&client_id=c` });
}

/**
 * Sends one token request and reads only its status.
 *
 * @param app - The endpoint.
 * @param grantType - The `grant_type` to send.
 * @returns The status code.
 */
async function statusOf(app: Awaited<ReturnType<typeof tokenEndpoint>>['app'], grantType: string): Promise<number> {
  const response = await send(app, grantType);
  return response.statusCode;
}

/**
 * Builds an OAuth error.
 *
 * @param code - Its code.
 * @returns The error.
 */
function oauth(code: AgentOAuthErrorCode): AgentOAuthError {
  return new AgentOAuthError(code, 'refused');
}

/**
 * Sends one token exchange as the MCP server does, naming the assistant's address.
 *
 * @param app - The endpoint.
 * @param from - The address the request connects from.
 * @param forwarded - The address it forwards.
 * @returns The status code.
 */
async function exchangeStatus(app: Awaited<ReturnType<typeof tokenEndpoint>>['app'], from: string, forwarded: string): Promise<number> {
  const response = await app.inject({
    method: 'POST',
    url: '/oauth/token',
    remoteAddress: from,
    headers: { ...FORM, 'x-forwarded-for': forwarded },
    payload: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:token-exchange')}&subject_token=wrong`,
  });
  return response.statusCode;
}

describe('POST /oauth/token token exchanges from the MCP server', () => {
  const MCP_SERVER = '172.16.103.3';

  it('counts a refused exchange under the assistant address the MCP server forwards, so one assistant cannot lock out the rest', async () => {
    const { app } = await tokenEndpoint(oauth('invalid_grant'), { mcpServers: [MCP_SERVER] });
    const statuses = [];
    for (const assistant of ['203.0.113.1', '203.0.113.1', '203.0.113.1', '203.0.113.2']) statuses.push(await exchangeStatus(app, MCP_SERVER, assistant));
    expect(statuses).toEqual([400, 400, 429, 400]);
    await app.close();
  });

  it('believes the forwarded address of nobody else', async () => {
    const { app } = await tokenEndpoint(oauth('invalid_grant'), { mcpServers: [MCP_SERVER] });
    const statuses = [];
    for (const named of ['203.0.113.1', '203.0.113.2', '203.0.113.3']) statuses.push(await exchangeStatus(app, '172.16.103.9', named));
    expect(statuses).toEqual([400, 400, 429]);
    await app.close();
  });

  it('keys the endpoint\'s request limit on the forwarded assistant address as well', async () => {
    const { app } = await tokenEndpoint(oauth('authorization_pending'), { mcpServers: [MCP_SERVER], tokenLimit: 1 });
    const first = await exchangeStatus(app, MCP_SERVER, '203.0.113.1');
    const again = await exchangeStatus(app, MCP_SERVER, '203.0.113.1');
    const another = await exchangeStatus(app, MCP_SERVER, '203.0.113.2');
    expect([first, again, another]).toEqual([400, 429, 400]);
    await app.close();
  });
});

describe('POST /oauth/token failed-authentication accounting', () => {
  it('counts a wrong client and then refuses the address before any use case runs', async () => {
    const { app } = await tokenEndpoint(oauth('invalid_client'));
    expect(await statusOf(app, 'refresh_token')).toBe(401);
    expect(await statusOf(app, 'refresh_token')).toBe(401);
    const locked = await send(app, 'refresh_token');
    expect(locked.statusCode).toBe(429);
    expect(locked.headers['retry-after']).toBeDefined();
    await app.close();
  });

  it('counts a wrong code or refresh token', async () => {
    const { app, failedAuthentication } = await tokenEndpoint(oauth('invalid_grant'));
    await send(app, 'authorization_code');
    await send(app, 'refresh_token');
    expect(failedAuthentication.retryAfterSeconds('127.0.0.1')).not.toBeNull();
    await app.close();
  });

  it('never counts a device client polling, even with a device code the server no longer knows', async () => {
    const { app, failedAuthentication } = await tokenEndpoint(oauth('invalid_grant'));
    for (let poll = 0; poll < 4; poll += 1) expect(await statusOf(app, DEVICE_CODE_GRANT)).toBe(400);
    expect(failedAuthentication.retryAfterSeconds('127.0.0.1')).toBeNull();
    await app.close();
  });

  it('answers 403 access_denied while agents are off, without counting a failure', async () => {
    const { app, failedAuthentication } = await tokenEndpoint(new AgentRefusedError(AgentRefusal.create('instance_setting')));
    const response = await send(app, 'refresh_token');
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ error: 'access_denied' });
    expect(failedAuthentication.retryAfterSeconds('127.0.0.1')).toBeNull();
    await app.close();
  });

  it('answers 503 temporarily_unavailable for a paused grant, without counting a failure', async () => {
    const { app, failedAuthentication } = await tokenEndpoint(oauth('temporarily_unavailable'));
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const response = await send(app, 'refresh_token');
      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({ error: 'temporarily_unavailable' });
    }
    expect(failedAuthentication.retryAfterSeconds('127.0.0.1')).toBeNull();
    await app.close();
  });

  it('gives a client the nonce for its next request with every answer to a good proof', async () => {
    const { app } = await tokenEndpoint(oauth('authorization_pending'));
    const response = await send(app, DEVICE_CODE_GRANT);
    expect(response.headers['dpop-nonce']).toBe('next-nonce');
    await app.close();
  });

  it('answers unsupported_grant_type for a grant the server does not offer', async () => {
    const { app } = await tokenEndpoint(oauth('invalid_grant'));
    const response = await send(app, 'password');
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: 'unsupported_grant_type' });
    await app.close();
  });
});
