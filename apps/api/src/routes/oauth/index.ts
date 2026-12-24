import type { FastifyInstance } from 'fastify';
import { installOAuthErrorHandling } from '../../plugins/agent-problem-details';
import { oauthAuthorizeRoute } from './authorize';
import { installOAuthFormParser } from './oauth-http';
import { oauthRegisterRoute } from './register';
import { oauthRevokeRoute } from './revoke';
import { oauthTokenRoute } from './token';
import { oauthWellKnownRoutes } from './well-known';

export { oauthDecisionRoute } from './decision';

/**
 * Registers the public authorization server endpoints in one encapsulated scope with RFC 6749 error
 * bodies and the form parser: discovery, authorization, token, revocation and registration. The consent
 * page's `decision` is registered with the session-checked routes instead.
 *
 * @param app - The Fastify instance.
 */
export async function oauthRoutes(app: FastifyInstance): Promise<void> {
  await app.register(async (scope) => {
    installOAuthErrorHandling(scope);
    installOAuthFormParser(scope);
    await scope.register(oauthWellKnownRoutes);
    await scope.register(oauthAuthorizeRoute);
    await scope.register(oauthTokenRoute);
    await scope.register(oauthRevokeRoute);
    await scope.register(oauthRegisterRoute);
  });
}
