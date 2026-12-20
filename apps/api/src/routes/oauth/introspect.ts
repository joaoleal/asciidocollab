import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sendOAuthError } from '../../plugins/agent-problem-details';
import { requestContextFrom } from '../../lib/request-context';
import { clientCredentialsOf, formOf, routeRateLimit, sendOAuthFailure } from './oauth-http';

/**
 * Keys the introspection limit by the calling client named in its Basic credentials, so one client's
 * traffic never spends another's allowance; a request without them is keyed by address.
 *
 * @param request - The introspection request, before its body is read.
 * @returns The rate-limit key.
 */
export function introspectionRateKey(request: FastifyRequest): string {
  const header = request.headers.authorization;
  if (header?.startsWith('Basic ')) {
    const decoded = Buffer.from(header.slice('Basic '.length), 'base64').toString('utf8');
    const separator = decoded.indexOf(':');
    if (separator > 0) return `client:${decoded.slice(0, separator)}`;
  }
  return `address:${request.ip}`;
}

/**
 * Registers `POST /oauth/introspect` (RFC 7662): confidential clients only, answering for their own
 * tokens and `{ active: false }` for anything else; every call is audited.
 *
 * @param app - The OAuth scope.
 */
export async function oauthIntrospectRoute(app: FastifyInstance): Promise<void> {
  app.post(
    '/oauth/introspect',
    { config: { rateLimit: { ...routeRateLimitOf(app), keyGenerator: introspectionRateKey } } },
    async (request, reply) => {
      const form = formOf(request);
      const credentials = clientCredentialsOf(request, form);
      if (credentials === null) return sendOAuthError(reply, 401, 'invalid_client', 'Identify the client.');
      const token = form['token'];
      if (token === undefined || token === '') return sendOAuthError(reply, 400, 'invalid_request', 'token is required.');
      const result = await request.server.agent.introspect.execute({ credentials, token, context: requestContextFrom(request) });
      if (!result.success) return sendOAuthFailure(reply, result.error);
      return reply.header('cache-control', 'no-store').send(result.value);
    },
  );
}

/**
 * Reads the configured introspection limit.
 *
 * @param app - The OAuth scope.
 * @returns The route's `max` and `timeWindow`.
 */
function routeRateLimitOf(app: FastifyInstance): { max: number; timeWindow: number } {
  return routeRateLimit(app.config.agent.oauth.introspect);
}
