import type { FastifyInstance } from 'fastify';
import { AGENT_SCOPES } from '@asciidocollab/primitives';
import { DPOP_ALGORITHMS } from '@asciidocollab/infrastructure';
import { AUTHORIZATION_DETAILS_TYPE } from '@asciidocollab/domain';
import { routeRateLimit } from './oauth-http';

/** The device grant's URN, as RFC 8628 names it. */
export const DEVICE_CODE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

/**
 * Registers discovery: the authorization server metadata (RFC 8414) and the protected resource metadata
 * of the agent interface (RFC 9728). Every address comes from the configured public URL. The
 * registration endpoint is listed only while clients may register themselves; the token-exchange grant
 * is listed once the MCP server ships. Discovery stays available while agents are off.
 *
 * @param app - The Fastify instance.
 */
export async function oauthWellKnownRoutes(app: FastifyInstance): Promise<void> {
  const config = { rateLimit: routeRateLimit(app.config.agent.oauth.discovery) };

  app.get('/.well-known/oauth-authorization-server', { config }, async (request, reply) => {
    const { addresses, settings } = request.server.agent;
    const { issuer } = addresses;
    const registration = (await settings.mode()) !== 'off' && (await settings.clientSelfRegistration());
    return reply.header('cache-control', 'no-store').send({
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      device_authorization_endpoint: `${issuer}/oauth/device_authorization`,
      revocation_endpoint: `${issuer}/oauth/revoke`,
      introspection_endpoint: `${issuer}/oauth/introspect`,
      ...(registration ? { registration_endpoint: `${issuer}/oauth/register` } : {}),
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token', DEVICE_CODE_GRANT],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'],
      revocation_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'],
      introspection_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
      dpop_signing_alg_values_supported: [...DPOP_ALGORITHMS],
      authorization_response_iss_parameter_supported: true,
      authorization_details_types_supported: [AUTHORIZATION_DETAILS_TYPE],
      scopes_supported: [...AGENT_SCOPES],
    });
  });

  app.get('/.well-known/oauth-protected-resource/agent/v1', { config }, async (request, reply) => {
    const { addresses } = request.server.agent;
    return reply.header('cache-control', 'no-store').send({
      resource: addresses.agentApiResource,
      authorization_servers: [addresses.issuer],
      scopes_supported: [...AGENT_SCOPES],
      bearer_methods_supported: ['header'],
      dpop_bound_access_tokens_required: true,
      dpop_signing_alg_values_supported: [...DPOP_ALGORITHMS],
    });
  });
}
