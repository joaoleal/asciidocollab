import type { FastifyInstance } from 'fastify';
import { AgentOAuthError, isRegistrableReturnAddress } from '@asciidocollab/domain';
import { AGENT_CLIENT_GRANT_TYPES } from '@asciidocollab/primitives';
import { sendOAuthError } from '../../plugins/agent-problem-details';
import { requestContextFrom } from '../../lib/request-context';
import { OAUTH_FORM_BODY_LIMIT, routeRateLimit, sendOAuthFailure } from './oauth-http';

/** An RFC 7591 registration request, as far as this server reads it. */
interface RegistrationBody {
  client_name: string;
  redirect_uris?: string[];
  grant_types?: string[];
  token_endpoint_auth_method?: 'none' | 'client_secret_basic' | 'client_secret_post';
}

/**
 * Registers `POST /oauth/register` (RFC 7591). It exists only while self-registration is on and agents
 * are not off (otherwise 404). A new client starts pending and cannot be granted anything until an
 * administrator approves it; a confidential client's secret is returned in this response only. Return addresses
 * and grant types this server cannot use are left out, and the answer lists what was kept (RFC 7591 §3.2.1); a
 * registration left without a return address is refused.
 *
 * @param app - The OAuth scope.
 */
export async function oauthRegisterRoute(app: FastifyInstance): Promise<void> {
  app.post<{ Body: RegistrationBody }>(
    '/oauth/register',
    {
      bodyLimit: OAUTH_FORM_BODY_LIMIT,
      schema: {
        body: {
          type: 'object',
          required: ['client_name'],
          properties: {
            client_name: { type: 'string', maxLength: 200 },
            redirect_uris: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 2048 } },
            grant_types: { type: 'array', maxItems: 5, items: { type: 'string', maxLength: 128 } },
            token_endpoint_auth_method: { type: 'string', enum: ['none', 'client_secret_basic', 'client_secret_post'] },
          },
        },
      },
      config: { rateLimit: routeRateLimit(app.config.agent.oauth.register) },
    },
    async (request, reply) => {
      const { body } = request;
      const method = body.token_endpoint_auth_method ?? 'client_secret_basic';
      const result = await request.server.agent.registerClient.execute({
        actorId: null,
        via: 'DYNAMIC_REGISTRATION',
        name: body.client_name,
        redirectUris: (body.redirect_uris ?? []).filter((uri) => isRegistrableReturnAddress(uri)),
        grantTypes: [...AGENT_CLIENT_GRANT_TYPES],
        confidential: method !== 'none',
        context: requestContextFrom(request),
      });
      if (!result.success) {
        if (!(result.error instanceof AgentOAuthError)) {
          return sendOAuthError(reply, 404, 'access_denied', 'Client registration is closed on this instance.');
        }
        return sendOAuthFailure(reply, result.error);
      }
      const { client, clientSecret } = result.value;
      return reply
        .status(201)
        .header('cache-control', 'no-store')
        .send({
          client_id: client.clientId,
          ...(clientSecret === null ? {} : { client_secret: clientSecret, client_secret_expires_at: 0 }),
          client_id_issued_at: Math.floor(client.createdAt.getTime() / 1000),
          client_name: client.name,
          redirect_uris: client.redirectUris,
          grant_types: client.grantTypes,
          token_endpoint_auth_method: clientSecret === null ? 'none' : method,
        });
    },
  );
}
