import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { AgentClient, AgentClientId, AgentOAuthError, Timestamps } from '@asciidocollab/domain';
import type { AgentRefusedError, ClientCredentials, Result } from '@asciidocollab/domain';
import { installOAuthErrorHandling } from '../../../src/plugins/agent-problem-details';
import { FailedAuthenticationLimiter } from '../../../src/plugins/agent-rate-limit';
import { installOAuthFormParser } from '../../../src/routes/oauth/oauth-http';
import { oauthIntrospectRoute } from '../../../src/routes/oauth/introspect';
import { decorateApp } from '../../helpers/decorate-app';

const LIMIT = { rateLimitMax: 2, rateLimitWindow: 60_000 };
const FAILURES = { rateLimitMax: 3, rateLimitWindow: 60_000 };

const ROW_IDS: Record<string, string> = {
  'server-a': '550e8400-e29b-41d4-a716-446655440021',
  'server-b': '550e8400-e29b-41d4-a716-446655440022',
};

/**
 * Stands in for client authentication: the secret `right` proves any known client.
 *
 * @param credentials - How the caller identified itself.
 * @returns The client, or `invalid_client`.
 */
async function authenticateCaller(credentials: ClientCredentials): Promise<Result<AgentClient, AgentOAuthError | AgentRefusedError>> {
  const id = ROW_IDS[credentials.clientId];
  if (id === undefined || credentials.clientSecret !== 'right') {
    return { success: false, error: new AgentOAuthError('invalid_client', 'Client authentication failed.') };
  }
  const at = new Date('2026-12-01T10:00:00Z');
  const client = AgentClient.create(
    {
      id: AgentClientId.create(id),
      clientId: credentials.clientId,
      name: credentials.clientId,
      ownerUserId: null,
      redirectUris: ['https://agent.example.com/cb'],
      grantTypes: ['authorization_code'],
      secretHash: 'a-hash',
      state: 'APPROVED',
      createdVia: 'ADMIN',
    },
    new Timestamps(at, at),
  );
  return { success: true, value: client };
}

/**
 * Builds an introspection endpoint where the secret `right` authenticates any client.
 *
 * @param limit - The endpoint's request limit.
 * @returns The app and the use case's answer stub.
 */
async function introspectionEndpoint(limit = LIMIT) {
  const app = Fastify({ trustProxy: true });
  const execute = jest.fn().mockResolvedValue({ success: true, value: { active: false } });
  await app.register(rateLimit, { global: false });
  decorateApp(app, 'config', { agent: { oauth: { introspect: limit } } });
  decorateApp(app, 'agent', {
    failedAuthentication: new FailedAuthenticationLimiter(FAILURES, Date.now, []),
    introspect: {
      authenticateCaller,
      execute,
    },
  });
  installOAuthErrorHandling(app);
  installOAuthFormParser(app);
  await app.register(oauthIntrospectRoute);
  await app.ready();
  return { app, execute };
}

/**
 * Sends one introspection request.
 *
 * @param app - The endpoint.
 * @param clientId - The client the credentials name.
 * @param address - Where the request comes from.
 * @param secret - The secret sent; the right one by default.
 * @returns The response.
 */
async function introspect(app: FastifyInstance, clientId: string, address: string, secret = 'right') {
  return app.inject({
    method: 'POST',
    url: '/oauth/introspect',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      authorization: `Basic ${Buffer.from(`${clientId}:${secret}`).toString('base64')}`,
      'x-forwarded-for': address,
    },
    payload: 'token=anything',
  });
}

describe('POST /oauth/introspect', () => {
  it('answers a confidential client about the token it asks for', async () => {
    const { app, execute } = await introspectionEndpoint();
    const response = await introspect(app, 'server-a', '198.51.100.1');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ active: false });
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ token: 'anything' }));
    await app.close();
  });

  it('refuses a caller whose secret is wrong without looking at the token', async () => {
    const { app, execute } = await introspectionEndpoint();
    const response = await introspect(app, 'server-a', '198.51.100.1', 'wrong');
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: 'invalid_client' });
    expect(execute).not.toHaveBeenCalled();
    await app.close();
  });

  it('limits an address that names a different client on every guess', async () => {
    const { app } = await introspectionEndpoint();
    const statuses: number[] = [];
    for (const clientId of ['a', 'b', 'c']) {
      const response = await introspect(app, clientId, '198.51.100.1', 'wrong');
      statuses.push(response.statusCode);
    }
    expect(statuses).toEqual([401, 401, 429]);
    await app.close();
  });

  it('never lets a stranger naming a client spend that client’s allowance', async () => {
    const { app } = await introspectionEndpoint();
    for (const address of ['203.0.113.1', '203.0.113.2', '203.0.113.3']) await introspect(app, 'server-a', address, 'wrong');
    const own = await introspect(app, 'server-a', '198.51.100.1');
    expect(own.statusCode).toBe(200);
    await app.close();
  });

  it('limits an authenticated client across every address it calls from', async () => {
    const { app } = await introspectionEndpoint();
    const answers = [];
    for (const address of ['198.51.100.1', '198.51.100.2', '198.51.100.3']) answers.push(await introspect(app, 'server-a', address));
    expect(answers.map((answer) => answer.statusCode)).toEqual([200, 200, 429]);
    expect(Number(answers[2]?.headers['retry-after'])).toBeGreaterThan(0);
    const other = await introspect(app, 'server-b', '198.51.100.4');
    expect(other.statusCode).toBe(200);
    await app.close();
  });

  it('counts wrong secrets as failed authentications and locks the address out, even with the right one', async () => {
    const { app, execute } = await introspectionEndpoint({ rateLimitMax: 100, rateLimitWindow: 60_000 });
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await introspect(app, 'server-a', '198.51.100.7', 'wrong');
      statuses.push(response.statusCode);
    }
    const locked = await introspect(app, 'server-a', '198.51.100.7');
    expect(statuses).toEqual([401, 401, 401]);
    expect(locked.statusCode).toBe(429);
    expect(Number(locked.headers['retry-after'])).toBeGreaterThan(0);
    expect(execute).not.toHaveBeenCalled();
    const elsewhere = await introspect(app, 'server-a', '198.51.100.8');
    expect(elsewhere.statusCode).toBe(200);
    await app.close();
  });
});
