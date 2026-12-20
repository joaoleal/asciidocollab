import type { FastifyInstance } from 'fastify';
import { AgentRefusedError } from '@asciidocollab/domain';
import { sendOAuthError } from '../../plugins/agent-problem-details';
import { requestContextFrom } from '../../lib/request-context';
import { DEVICE_CODE_GRANT } from './well-known';
import { routeRateLimit, sendOAuthFailure } from './oauth-http';

/** An RFC 7591 registration request, as far as this server reads it. */
interface RegistrationBody {
  client_name: string;
  redirect_uris?: string[];
  grant_types?: string[];
  token_endpoint_auth_method?: 'none' | 'client_secret_basic' | 'client_secret_post';
}

/** RFC grant type names mapped to the stored ones. */
const GRANT_TYPES: Readonly<Record<string, string>> = {
  authorization_code: 'authorization_code',
  refresh_token: 'refresh_token',
  [DEVICE_CODE_GRANT]: 'device_code',
};

/** Stored grant type names mapped back to RFC ones. */
const RFC_GRANT_TYPES: Readonly<Record<string, string>> = {
  authorization_code: 'authorization_code',
  refresh_token: 'refresh_token',
  device_code: DEVICE_CODE_GRANT,
};

/**
 * Registers `POST /oauth/register` (RFC 7591). It exists only while self-registration is on and agents
 * are not off (otherwise 404). A new client starts pending and cannot be granted anything until an
 * administrator approves it; a confidential client's secret is returned in this response only.
 *
 * @param app - The OAuth scope.
 */
export async function oauthRegisterRoute(app: FastifyInstance): Promise<void> {
  app.post<{ Body: RegistrationBody }>(
    '/oauth/register',
    {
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
      const grantTypes = (body.grant_types ?? ['authorization_code', 'refresh_token']).map((name) => GRANT_TYPES[name] ?? name);
      const result = await request.server.agent.registerClient.execute({
        actorId: null,
        via: 'DYNAMIC_REGISTRATION',
        name: body.client_name,
        redirectUris: body.redirect_uris ?? [],
        grantTypes,
        confidential: method !== 'none',
        context: requestContextFrom(request),
      });
      if (!result.success) {
        if (result.error instanceof AgentRefusedError) {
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
          grant_types: client.grantTypes.map((grantType) => RFC_GRANT_TYPES[grantType] ?? grantType),
          token_endpoint_auth_method: clientSecret === null ? 'none' : method,
        });
    },
  );
}
