import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { AgentOAuthError, AgentRefusal, AgentRefusedError } from '@asciidocollab/domain';
import type { AgentOAuthErrorCode } from '@asciidocollab/domain';
import { FailedAuthenticationLimiter } from '../../../src/plugins/agent-rate-limit';
import { installOAuthFormParser } from '../../../src/routes/oauth/oauth-http';
import { oauthTokenRoute } from '../../../src/routes/oauth/token';
import { decorateApp } from '../../helpers/decorate-app';

const ISSUER = 'https://docs.example.test';
const LIMIT = { rateLimitMax: 2, rateLimitWindow: 60_000 };
const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

/**
 * Builds a token endpoint whose use cases all answer `failure`, behind a real failure counter.
 *
 * @param failure - What every grant type's use case answers.
 * @returns The app and the counter.
 */
async function tokenEndpoint(failure: AgentOAuthError | AgentRefusedError) {
  const app = Fastify();
  await app.register(rateLimit, { global: false });
  const failedAuthentication = new FailedAuthenticationLimiter(LIMIT, Date.now, []);
  const answer = jest.fn().mockResolvedValue({ success: false, error: failure });
  decorateApp(app, 'config', { agent: { oauth: { token: { rateLimitMax: 100, rateLimitWindow: 60_000 } } } });
  decorateApp(app, 'agent', {
    addresses: { issuer: ISSUER, agentApiResource: `${ISSUER}/agent/v1`, mcpResource: `${ISSUER}/mcp` },
    failedAuthentication,
    exchangeCode: { execute: answer },
    refresh: { execute: answer },
  });
  installOAuthFormParser(app);
  await app.register(oauthTokenRoute);
  await app.ready();
  return { app, failedAuthentication, answer };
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

  it('answers unsupported_grant_type for a grant the server does not offer', async () => {
    const { app } = await tokenEndpoint(oauth('invalid_grant'));
    for (const grantType of [
      'password',
      'urn:ietf:params:oauth:grant-type:device_code',
      'urn:ietf:params:oauth:grant-type:token-exchange',
    ]) {
      const response = await send(app, grantType);
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: 'unsupported_grant_type' });
    }
    await app.close();
  });

  it('issues nothing for any resource but the MCP server', async () => {
    const { app, answer } = await tokenEndpoint(oauth('invalid_grant'));
    const response = await app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: FORM,
      payload: new URLSearchParams({ grant_type: 'refresh_token', client_id: 'c', resource: `${ISSUER}/agent/v1` }).toString(),
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: 'invalid_target' });
    expect(answer).not.toHaveBeenCalled();
    await app.close();
  });
});
