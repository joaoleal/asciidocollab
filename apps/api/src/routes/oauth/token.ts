import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AgentOAuthError, refuseOtherResource } from '@asciidocollab/domain';
import type { AgentOAuthError as AgentOAuthErrorType, AgentRefusedError, IssuedAgentTokens, Result } from '@asciidocollab/domain';
import { sendOAuthError } from '../../plugins/agent-problem-details';
import { installFailedAuthenticationGuard } from '../../plugins/agent-rate-limit';
import { requestContextFrom } from '../../lib/request-context';
import { OAUTH_FORM_BODY_LIMIT, clientCredentialsOf, formOf, routeRateLimit, sendOAuthFailure } from './oauth-http';
import type { OAuthForm } from './oauth-http';

/** What a grant type's use case answers. */
type TokenResult = Result<IssuedAgentTokens, AgentOAuthErrorType | AgentRefusedError>;

/** Errors of a wrong client, code or refresh token, which count as failed authentications of the address. */
const FAILED_AUTHENTICATION: ReadonlySet<string> = new Set(['invalid_client', 'invalid_grant']);

/**
 * Sends issued tokens (RFC 6749 §5.1), never cached.
 *
 * @param reply - Fastify reply the answer is sent on.
 * @param tokens - What the use case issued.
 * @returns The sent reply.
 */
function sendTokens(reply: FastifyReply, tokens: IssuedAgentTokens): FastifyReply {
  return reply
    .header('cache-control', 'no-store')
    .header('pragma', 'no-cache')
    .send({
      access_token: tokens.accessToken,
      token_type: 'Bearer',
      expires_in: tokens.expiresIn,
      refresh_token: tokens.refreshToken,
      scope: tokens.scopes.join(' '),
      authorization_details: tokens.authorizationDetails,
    });
}

/**
 * Runs the use case for the request's grant type.
 *
 * @param request - The token request.
 * @param form - Its form body.
 * @returns The answer, or null for a grant type the server does not support.
 */
async function issueFor(request: FastifyRequest, form: OAuthForm): Promise<TokenResult | null> {
  const { agent } = request.server;
  const grantType = form['grant_type'];
  if (grantType !== 'authorization_code' && grantType !== 'refresh_token') return null;
  const credentials = clientCredentialsOf(request, form);
  if (credentials === null) return { success: false, error: new AgentOAuthError('invalid_client', 'Identify the client.') };
  const context = requestContextFrom(request);
  if (grantType === 'refresh_token') return agent.refresh.execute({ credentials, refreshToken: form['refresh_token'] ?? '', context });
  return agent.exchangeCode.execute({
    credentials,
    code: form['code'] ?? '',
    redirectUri: form['redirect_uri'] ?? '',
    codeVerifier: form['code_verifier'] ?? '',
    context,
  });
}

/**
 * Registers `POST /oauth/token` in a scope of its own, guarded by the failed-authentication counter it shares with
 * revocation, the MCP server's exchange and the agent interface. It issues Bearer tokens for the MCP server, the only
 * resource: a request that names another is refused.
 *
 * @param app - The OAuth scope.
 */
export async function oauthTokenRoute(app: FastifyInstance): Promise<void> {
  await app.register(async (scope) => {
    installFailedAuthenticationGuard(scope, (request) => request.server.agent.failedAuthentication);
    scope.post('/oauth/token', { bodyLimit: OAUTH_FORM_BODY_LIMIT, config: { rateLimit: routeRateLimit(app.config.agent.oauth.token) } }, async (request, reply) => {
      const { failedAuthentication, addresses } = request.server.agent;
      const form = formOf(request);
      if (form['grant_type'] === undefined) return sendOAuthError(reply, 400, 'invalid_request', 'grant_type is required.');
      const otherResource = refuseOtherResource(form['resource'], addresses);
      if (otherResource !== null) return sendOAuthFailure(reply, otherResource);
      const result = await issueFor(request, form);
      if (result === null) return sendOAuthError(reply, 400, 'unsupported_grant_type');
      if (result.success) return sendTokens(reply, result.value);
      if (result.error instanceof AgentOAuthError && FAILED_AUTHENTICATION.has(result.error.code)) {
        failedAuthentication.recordFailure(failedAuthentication.clientAddressOf(request));
      }
      return sendOAuthFailure(reply, result.error);
    });
  });
}
