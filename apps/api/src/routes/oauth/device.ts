import type { FastifyInstance } from 'fastify';
import { UserId } from '@asciidocollab/domain';
import { sendOAuthError } from '../../plugins/agent-problem-details';
import { installFailedAuthenticationGuard } from '../../plugins/agent-rate-limit';
import { getAuthenticatedUserId } from '../../plugins/require-auth';
import { sendBrowserOAuthFailure } from './decision';
import { clientCredentialsOf, formOf, recordFailedClientAuthentication, routeRateLimit, sendOAuthFailure } from './oauth-http';
import '../../types/session';

/**
 * Registers `POST /oauth/device_authorization` (RFC 8628 §3.1) on the OAuth scope: the client gets a
 * device code to poll with and a short user code for its person to type on the device page. It checks client
 * secrets, so it shares the failed-authentication lockout of the token endpoint, in a scope of its own.
 *
 * @param app - The OAuth scope.
 */
export async function oauthDeviceAuthorizationRoute(app: FastifyInstance): Promise<void> {
  await app.register(async (scope) => {
    installFailedAuthenticationGuard(scope, (request) => request.server.agent.failedAuthentication);
    scope.post(
      '/oauth/device_authorization',
      { config: { rateLimit: routeRateLimit(app.config.agent.oauth.deviceAuthorization) } },
      async (request, reply) => {
        const form = formOf(request);
        const credentials = clientCredentialsOf(request, form);
        if (credentials === null) return sendOAuthError(reply, 401, 'invalid_client', 'Identify the client.');
        const result = await request.server.agent.startDevice.execute({
          credentials,
          ...(form['scope'] === undefined ? {} : { scope: form['scope'] }),
          ...(form['resource'] === undefined ? {} : { resource: form['resource'] }),
          ...(form['authorization_details'] === undefined ? {} : { authorizationDetails: form['authorization_details'] }),
        });
        if (!result.success) {
          recordFailedClientAuthentication(request, result.error);
          return sendOAuthFailure(reply, result.error);
        }
        const started = result.value;
        return reply.header('cache-control', 'no-store').send({
          device_code: started.deviceCode,
          user_code: started.userCode,
          verification_uri: started.verificationUri,
          verification_uri_complete: started.verificationUriComplete,
          expires_in: started.expiresIn,
          interval: started.interval,
        });
      },
    );
  });
}

/**
 * Registers `POST /oauth/device/verify` on the browser scope (session and origin checked there): the
 * signed-in person's typed code leads to its consent request, attempt-limited per session and address.
 * It stays available while agents are off so a started request can still be denied.
 *
 * @param app - The browser scope.
 */
export async function oauthDeviceVerifyRoute(app: FastifyInstance): Promise<void> {
  app.post<{ Body: { userCode: string } }>(
    '/oauth/device/verify',
    {
      schema: {
        body: {
          type: 'object',
          required: ['userCode'],
          additionalProperties: false,
          properties: { userCode: { type: 'string', minLength: 1, maxLength: 32 } },
        },
      },
      config: { rateLimit: routeRateLimit(app.config.agent.oauth.deviceVerify) },
    },
    async (request, reply) => {
      const result = await request.server.agent.verifyUserCode.execute({
        userCode: request.body.userCode,
        userId: UserId.create(getAuthenticatedUserId(request)),
        sessionId: request.session.sessionId,
        address: request.ip,
      });
      if (!result.success) return sendBrowserOAuthFailure(reply, result.error);
      return reply.header('cache-control', 'no-store').send({ requestId: result.value.requestId });
    },
  );
}
