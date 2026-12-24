import type { FastifyInstance } from 'fastify';
import { sendOAuthError } from '../../plugins/agent-problem-details';
import { installFailedAuthenticationGuard } from '../../plugins/agent-rate-limit';
import { requestContextFrom } from '../../lib/request-context';
import { OAUTH_FORM_BODY_LIMIT, clientCredentialsOf, formOf, recordFailedClientAuthentication, routeRateLimit, sendOAuthFailure } from './oauth-http';

/**
 * Registers `POST /oauth/revoke` (RFC 7009): the client revokes one of its tokens; a refresh token ends
 * the whole grant. Always 200 for an authenticated client, whatever the token was. Stays available while
 * agents are off. A wrong client secret counts as a failed authentication for the address, which the
 * token endpoint and the agent interface share, and a locked-out address is refused before anything runs.
 *
 * @param app - The OAuth scope.
 */
export async function oauthRevokeRoute(app: FastifyInstance): Promise<void> {
  await app.register(async (scope) => {
    installFailedAuthenticationGuard(scope, (request) => request.server.agent.failedAuthentication);
    scope.post('/oauth/revoke', { bodyLimit: OAUTH_FORM_BODY_LIMIT, config: { rateLimit: routeRateLimit(app.config.agent.oauth.revoke) } }, async (request, reply) => {
      const form = formOf(request);
      const credentials = clientCredentialsOf(request, form);
      if (credentials === null) return sendOAuthError(reply, 401, 'invalid_client', 'Identify the client.');
      const token = form['token'];
      if (token === undefined || token === '') return sendOAuthError(reply, 400, 'invalid_request', 'token is required.');
      const result = await request.server.agent.revoke.execute({ credentials, token, context: requestContextFrom(request) });
      if (!result.success) {
        recordFailedClientAuthentication(request, result.error);
        return sendOAuthFailure(reply, result.error);
      }
      return reply.header('cache-control', 'no-store').status(200).send();
    });
  });
}
