import type { FastifyInstance } from 'fastify';
import { installOAuthErrorHandling } from '../../plugins/agent-problem-details';
import { oauthAuthorizeRoute } from './authorize';
import { oauthDeviceAuthorizationRoute } from './device';
import { oauthIntrospectRoute } from './introspect';
import { installOAuthFormParser } from './oauth-http';
import { oauthRegisterRoute } from './register';
import { oauthRevokeRoute } from './revoke';
import { oauthTokenRoute } from './token';
import { oauthWellKnownRoutes } from './well-known';

export { oauthDecisionRoute } from './decision';
export { oauthDeviceVerifyRoute } from './device';

/**
 * Registers the public authorization server endpoints in one encapsulated scope with RFC 6749 error
 * bodies and the form parser: discovery, authorization, device authorization, token, revocation,
 * introspection and registration. The two browser routes (`decision`, `device/verify`) are registered
 * with the session-checked routes instead.
 *
 * @param app - The Fastify instance.
 */
export async function oauthRoutes(app: FastifyInstance): Promise<void> {
  await app.register(async (scope) => {
    installOAuthErrorHandling(scope);
    installOAuthFormParser(scope);
    await scope.register(oauthWellKnownRoutes);
    await scope.register(oauthAuthorizeRoute);
    await scope.register(oauthDeviceAuthorizationRoute);
    await scope.register(oauthTokenRoute);
    await scope.register(oauthRevokeRoute);
    await scope.register(oauthIntrospectRoute);
    await scope.register(oauthRegisterRoute);
  });
}
