import type { FastifyInstance } from 'fastify';
import { AGENT_CLIENT_GRANT_TYPES, AGENT_SCOPES } from '@asciidocollab/primitives';
import { AUTHORIZATION_DETAILS_TYPE } from '@asciidocollab/domain';
import { refuseEmbeddedLoad } from '../../plugins/refuse-embedded-load';
import { routeRateLimit } from './oauth-http';

/**
 * Registers discovery: the authorization server metadata (RFC 8414) and the protected resource metadata
 * (RFC 9728) of the MCP server, the only resource there is to the outside. No document describes the agent
 * interface, which is internal. Every address comes from the configured public URL. The registration endpoint is listed only while clients
 * may register themselves. Discovery stays available while agents are off.
 *
 * @param app - The Fastify instance.
 */
export async function oauthWellKnownRoutes(app: FastifyInstance): Promise<void> {
  const options = { onRequest: refuseEmbeddedLoad, config: { rateLimit: routeRateLimit(app.config.agent.oauth.discovery) } };

  app.get('/.well-known/oauth-authorization-server', options, async (request, reply) => {
    const { addresses, settings } = request.server.agent;
    const { issuer } = addresses;
    const registration = (await settings.mode()) !== 'off' && (await settings.clientSelfRegistration());
    return reply.header('cache-control', 'no-store').send({
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      revocation_endpoint: `${issuer}/oauth/revoke`,
      ...(registration ? { registration_endpoint: `${issuer}/oauth/register` } : {}),
      response_types_supported: ['code'],
      grant_types_supported: [...AGENT_CLIENT_GRANT_TYPES],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'],
      revocation_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
      authorization_details_types_supported: [AUTHORIZATION_DETAILS_TYPE],
      scopes_supported: [...AGENT_SCOPES],
    });
  });

  app.get('/.well-known/oauth-protected-resource/mcp', options, async (request, reply) => {
    const { issuer, mcpResource } = request.server.agent.addresses;
    return reply.header('cache-control', 'no-store').send({
      resource: mcpResource,
      authorization_servers: [issuer],
      scopes_supported: [...AGENT_SCOPES],
      bearer_methods_supported: ['header'],
    });
  });
}
