import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { AgentOAuthError } from '@asciidocollab/domain';
import type { AgentRefusedError, Result, StartDeviceAuthorizationCommand, StartedDeviceAuthorization } from '@asciidocollab/domain';
import { installOAuthErrorHandling } from '../../../src/plugins/agent-problem-details';
import { FailedAuthenticationLimiter } from '../../../src/plugins/agent-rate-limit';
import { oauthDeviceAuthorizationRoute } from '../../../src/routes/oauth/device';
import { installOAuthFormParser } from '../../../src/routes/oauth/oauth-http';
import { decorateApp } from '../../helpers/decorate-app';

const FAILURES = { rateLimitMax: 3, rateLimitWindow: 60_000 };

const STARTED: StartedDeviceAuthorization = {
  deviceCode: 'device-code',
  userCode: 'ABCD-EFGH',
  verificationUri: 'https://app.example/device',
  verificationUriComplete: 'https://app.example/device?user_code=ABCD-EFGH',
  expiresIn: 600,
  interval: 5,
};

/**
 * Stands in for starting a device authorization: the secret `right` authenticates the client.
 *
 * @param command - The device authorization request.
 * @returns The codes, or `invalid_client` for a wrong secret.
 */
async function startDevice(command: StartDeviceAuthorizationCommand): Promise<Result<StartedDeviceAuthorization, AgentOAuthError | AgentRefusedError>> {
  if (command.credentials.clientSecret !== 'right') {
    return { success: false, error: new AgentOAuthError('invalid_client', 'Client authentication failed.') };
  }
  return { success: true, value: STARTED };
}

/**
 * Builds a device authorization endpoint behind a real failed-authentication counter.
 *
 * @returns The app and the use case's stub.
 */
async function deviceEndpoint() {
  const app = Fastify({ trustProxy: true });
  const execute = jest.fn(startDevice);
  await app.register(rateLimit, { global: false });
  decorateApp(app, 'config', { agent: { oauth: { deviceAuthorization: { rateLimitMax: 100, rateLimitWindow: 60_000 } } } });
  decorateApp(app, 'agent', {
    failedAuthentication: new FailedAuthenticationLimiter(FAILURES, Date.now, []),
    startDevice: { execute },
  });
  installOAuthErrorHandling(app);
  installOAuthFormParser(app);
  await app.register(oauthDeviceAuthorizationRoute);
  await app.ready();
  return { app, execute };
}

/**
 * Asks for a device code.
 *
 * @param app - The endpoint.
 * @param address - Where the request comes from.
 * @param secret - The client secret sent; the right one by default.
 * @returns The response.
 */
async function start(app: FastifyInstance, address: string, secret = 'right') {
  return app.inject({
    method: 'POST',
    url: '/oauth/device_authorization',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      authorization: `Basic ${Buffer.from(`server-a:${secret}`).toString('base64')}`,
      'x-forwarded-for': address,
    },
    payload: 'scope=documents%3Aread',
  });
}

describe('POST /oauth/device_authorization', () => {
  it('gives an authenticated client its device and user codes', async () => {
    const { app } = await deviceEndpoint();
    const response = await start(app, '198.51.100.1');
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toMatchObject({ device_code: 'device-code', user_code: 'ABCD-EFGH', interval: 5 });
    await app.close();
  });

  it('counts wrong secrets as failed authentications and locks the address out, even with the right one', async () => {
    const { app, execute } = await deviceEndpoint();
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await start(app, '198.51.100.7', 'wrong');
      statuses.push(response.statusCode);
    }
    const locked = await start(app, '198.51.100.7');
    expect(statuses).toEqual([401, 401, 401]);
    expect(locked.statusCode).toBe(429);
    expect(Number(locked.headers['retry-after'])).toBeGreaterThan(0);
    expect(execute).toHaveBeenCalledTimes(3);
    const elsewhere = await start(app, '198.51.100.8');
    expect(elsewhere.statusCode).toBe(200);
    await app.close();
  });
});
