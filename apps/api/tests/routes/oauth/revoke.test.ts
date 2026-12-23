import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { AgentOAuthError } from '@asciidocollab/domain';
import type { Result, RevokeAgentTokenCommand } from '@asciidocollab/domain';
import { installOAuthErrorHandling } from '../../../src/plugins/agent-problem-details';
import { FailedAuthenticationLimiter } from '../../../src/plugins/agent-rate-limit';
import { installOAuthFormParser } from '../../../src/routes/oauth/oauth-http';
import { oauthRevokeRoute } from '../../../src/routes/oauth/revoke';
import { decorateApp } from '../../helpers/decorate-app';

const FAILURES = { rateLimitMax: 3, rateLimitWindow: 60_000 };

/**
 * Stands in for revocation: the secret `right` authenticates the client, and any token is then accepted.
 *
 * @param command - The revocation request.
 * @returns Success, or `invalid_client` for a wrong secret.
 */
async function revoke(command: RevokeAgentTokenCommand): Promise<Result<void, AgentOAuthError>> {
  if (command.credentials.clientSecret !== 'right') {
    return { success: false, error: new AgentOAuthError('invalid_client', 'Client authentication failed.') };
  }
  return { success: true, value: undefined };
}

/**
 * Builds a revocation endpoint behind a real failed-authentication counter.
 *
 * @returns The app and the use case's stub.
 */
async function revocationEndpoint() {
  const app = Fastify({ trustProxy: true });
  const execute = jest.fn(revoke);
  await app.register(rateLimit, { global: false });
  decorateApp(app, 'config', { agent: { oauth: { revoke: { rateLimitMax: 100, rateLimitWindow: 60_000 } } } });
  decorateApp(app, 'agent', {
    failedAuthentication: new FailedAuthenticationLimiter(FAILURES, Date.now, []),
    revoke: { execute },
  });
  installOAuthErrorHandling(app);
  installOAuthFormParser(app);
  await app.register(oauthRevokeRoute);
  await app.ready();
  return { app, execute };
}

/**
 * Sends one revocation request.
 *
 * @param app - The endpoint.
 * @param address - Where the request comes from.
 * @param secret - The client secret sent; the right one by default.
 * @returns The response.
 */
async function send(app: FastifyInstance, address: string, secret = 'right') {
  return app.inject({
    method: 'POST',
    url: '/oauth/revoke',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      authorization: `Basic ${Buffer.from(`server-a:${secret}`).toString('base64')}`,
      'x-forwarded-for': address,
    },
    payload: 'token=anything',
  });
}

describe('POST /oauth/revoke', () => {
  it('answers 200 to an authenticated client, whatever the token was', async () => {
    const { app, execute } = await revocationEndpoint();
    const response = await send(app, '198.51.100.1');
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ token: 'anything' }));
    await app.close();
  });

  it('refuses a client whose secret is wrong', async () => {
    const { app } = await revocationEndpoint();
    const response = await send(app, '198.51.100.1', 'wrong');
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: 'invalid_client' });
    await app.close();
  });

  it('counts wrong secrets as failed authentications and locks the address out, even with the right one', async () => {
    const { app, execute } = await revocationEndpoint();
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await send(app, '198.51.100.7', 'wrong');
      statuses.push(response.statusCode);
    }
    const locked = await send(app, '198.51.100.7');
    expect(statuses).toEqual([401, 401, 401]);
    expect(locked.statusCode).toBe(429);
    expect(Number(locked.headers['retry-after'])).toBeGreaterThan(0);
    expect(execute).toHaveBeenCalledTimes(3);
    const elsewhere = await send(app, '198.51.100.8');
    expect(elsewhere.statusCode).toBe(200);
    await app.close();
  });
});
