import type { FastifyInstance } from 'fastify';
import { sendOAuthError } from '../../plugins/agent-problem-details';
import { requestContextFrom } from '../../lib/request-context';
import { clientCredentialsOf, formOf, routeRateLimit, sendOAuthFailure } from './oauth-http';

/**
 * Registers `POST /oauth/revoke` (RFC 7009): the client revokes one of its tokens; a refresh token ends
 * the whole grant. Always 200 for an authenticated client, whatever the token was. Stays available while
 * agents are off.
 *
 * @param app - The OAuth scope.
 */
export async function oauthRevokeRoute(app: FastifyInstance): Promise<void> {
  app.post('/oauth/revoke', { config: { rateLimit: routeRateLimit(app.config.agent.oauth.revoke) } }, async (request, reply) => {
    const form = formOf(request);
    const credentials = clientCredentialsOf(request, form);
    if (credentials === null) return sendOAuthError(reply, 401, 'invalid_client', 'Identify the client.');
    const token = form['token'];
    if (token === undefined || token === '') return sendOAuthError(reply, 400, 'invalid_request', 'token is required.');
    const result = await request.server.agent.revoke.execute({ credentials, token, context: requestContextFrom(request) });
    if (!result.success) return sendOAuthFailure(reply, result.error);
    return reply.header('cache-control', 'no-store').status(200).send();
  });
}
