import type { FastifyInstance } from 'fastify';
import { sendOAuthError } from '../../plugins/agent-problem-details';
import { FixedWindowLimiter, installFailedAuthenticationGuard, tooManyRequests } from '../../plugins/agent-rate-limit';
import { requestContextFrom } from '../../lib/request-context';
import { clientCredentialsOf, formOf, recordFailedClientAuthentication, routeRateLimit, sendOAuthFailure } from './oauth-http';

/**
 * Registers `POST /oauth/introspect` (RFC 7662): confidential clients only, answering for their own
 * tokens and `{ active: false }` for anything else; every call is audited. The limit applies per address
 * before the caller is authenticated, because the client id it names is still a claim, and again per
 * client once its secret was checked, so one client's traffic never spends another's allowance. A wrong
 * client secret counts as a failed authentication for the address, as on the token endpoint, and a
 * locked-out address is refused before anything runs.
 *
 * @param app - The OAuth scope.
 */
export async function oauthIntrospectRoute(app: FastifyInstance): Promise<void> {
  const limit = app.config.agent.oauth.introspect;
  const perClient = new FixedWindowLimiter();
  await app.register(async (scope) => {
    installFailedAuthenticationGuard(scope, (request) => request.server.agent.failedAuthentication);
    scope.post(
      '/oauth/introspect',
      { config: { rateLimit: routeRateLimit(limit) } },
      async (request, reply) => {
        const form = formOf(request);
        const credentials = clientCredentialsOf(request, form);
        if (credentials === null) return sendOAuthError(reply, 401, 'invalid_client', 'Identify the client.');
        const token = form['token'];
        if (token === undefined || token === '') return sendOAuthError(reply, 400, 'invalid_request', 'token is required.');
        const { introspect } = request.server.agent;
        const caller = await introspect.authenticateCaller(credentials);
        if (!caller.success) {
          recordFailedClientAuthentication(request, caller.error);
          return sendOAuthFailure(reply, caller.error);
        }
        const counted = perClient.hit(caller.value.id.value, limit, Date.now());
        if (!counted.allowed) throw tooManyRequests(reply, counted.resetSeconds);
        const result = await introspect.execute({ credentials, token, context: requestContextFrom(request) });
        if (!result.success) {
          recordFailedClientAuthentication(request, result.error);
          return sendOAuthFailure(reply, result.error);
        }
        return reply.header('cache-control', 'no-store').send(result.value);
      },
    );
  });
}
