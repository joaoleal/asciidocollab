import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ACCESS_TOKEN_TYPE, AgentOAuthError, DpopNonceRequiredError, TOKEN_EXCHANGE_GRANT } from '@asciidocollab/domain';
import type { AgentOAuthError as AgentOAuthErrorType, AgentRefusedError, IssuedAgentTokens, Result } from '@asciidocollab/domain';
import { sendOAuthError } from '../../plugins/agent-problem-details';
import { installFailedAuthenticationGuard } from '../../plugins/agent-rate-limit';
import { DEVICE_CODE_GRANT } from './well-known';
import { clientCredentialsOf, formOf, routeRateLimit, sendOAuthFailure } from './oauth-http';
import type { OAuthForm } from './oauth-http';

/** What a grant type's use case answers. */
type TokenResult = Result<IssuedAgentTokens, AgentOAuthErrorType | AgentRefusedError>;

/**
 * Sends issued tokens (RFC 6749 §5.1, RFC 9449 `token_type: DPoP`), never cached. An exchange also names
 * the type of what it issued, as RFC 8693 §2.2.1 requires.
 *
 * @param reply - Fastify reply the answer is sent on.
 * @param tokens - What the use case issued.
 * @param exchanged - Whether the tokens answer a token exchange.
 * @returns The sent reply.
 */
function sendTokens(reply: FastifyReply, tokens: IssuedAgentTokens, exchanged: boolean): FastifyReply {
  return reply
    .header('cache-control', 'no-store')
    .header('pragma', 'no-cache')
    .send({
      access_token: tokens.accessToken,
      ...(exchanged ? { issued_token_type: ACCESS_TOKEN_TYPE } : {}),
      token_type: 'DPoP',
      expires_in: tokens.expiresIn,
      ...(tokens.refreshToken === null ? {} : { refresh_token: tokens.refreshToken }),
      scope: tokens.scopes.join(' '),
      authorization_details: tokens.authorizationDetails,
    });
}

/**
 * Tells whether a failed token request counts as a failed authentication for its address: a wrong
 * client secret, a wrong code or refresh token. A device client polling (pending, slow down, denied,
 * expired) never counts, nor does a wrong device code, which a slow poller may hold legitimately.
 *
 * @param grantType - The request's grant type.
 * @param result - The use case's answer.
 * @returns True when it counts.
 */
function countsAsFailedAuthentication(grantType: string, result: TokenResult): boolean {
  if (result.success || !(result.error instanceof AgentOAuthError)) return false;
  if (result.error.code === 'invalid_client') return true;
  return grantType !== DEVICE_CODE_GRANT && result.error.code === 'invalid_grant';
}

/**
 * Runs the use case for the request's grant type.
 *
 * @param request - The token request.
 * @param form - Its form body.
 * @param jkt - Thumbprint of the key its verified DPoP proof was signed with.
 * @returns The answer, or null for a grant type the server does not support or missing credentials.
 */
async function issueFor(request: FastifyRequest, form: OAuthForm, jkt: string): Promise<TokenResult | null> {
  const { agent } = request.server;
  const context = { ipAddress: request.ip, userAgent: request.headers['user-agent'] };
  // Open to any caller: what it issues acts under the subject token's grant and can reach no further.
  if (form['grant_type'] === TOKEN_EXCHANGE_GRANT) {
    return agent.exchangeMcp.execute({
      subjectToken: form['subject_token'] ?? '',
      subjectTokenType: form['subject_token_type'] ?? '',
      resource: form['resource'] ?? '',
      subjectDpop: form['subject_dpop'] ?? null,
      jkt,
      context,
    });
  }
  const credentials = clientCredentialsOf(request, form);
  if (credentials === null) return { success: false, error: new AgentOAuthError('invalid_client', 'Identify the client.') };
  switch (form['grant_type']) {
    case 'authorization_code': {
      return agent.exchangeCode.execute({
        credentials,
        code: form['code'] ?? '',
        redirectUri: form['redirect_uri'] ?? '',
        codeVerifier: form['code_verifier'] ?? '',
        jkt,
        context,
      });
    }
    case 'refresh_token': {
      return agent.refresh.execute({ credentials, refreshToken: form['refresh_token'] ?? '', jkt, context });
    }
    case DEVICE_CODE_GRANT: {
      return agent.pollDevice.execute({ credentials, deviceCode: form['device_code'] ?? '', jkt, context });
    }
    default: {
      return null;
    }
  }
}

/**
 * Registers `POST /oauth/token` in a scope of its own, guarded by the failed-authentication counter it
 * shares with the agent interface. Every request needs a valid DPoP proof for this URL carrying a
 * current server nonce (`use_dpop_nonce` otherwise, with a fresh `DPoP-Nonce`), and every answer past that
 * check carries the nonce for the next request; the tokens are bound to the proof's key. A token exchange
 * (RFC 8693) trades an MCP token, with the proof the agent sent to the MCP server, for a short-lived
 * agent-interface token bound to the caller's key.
 *
 * @param app - The OAuth scope.
 */
export async function oauthTokenRoute(app: FastifyInstance): Promise<void> {
  await app.register(async (scope) => {
    installFailedAuthenticationGuard(scope, (request) => request.server.agent.failedAuthentication);
    // Counted per assistant, not per MCP server, as the failures are: every assistant on MCP exchanges from its address.
    const rateLimit = { ...routeRateLimit(app.config.agent.oauth.token), keyGenerator: (request: FastifyRequest) => request.server.agent.failedAuthentication.clientAddressOf(request) };
    scope.post('/oauth/token', { config: { rateLimit } }, async (request, reply) => {
      const { agent } = request.server;
      const form = formOf(request);
      const grantType = form['grant_type'];
      if (grantType === undefined) return sendOAuthError(reply, 400, 'invalid_request', 'grant_type is required.');
      const proof = request.headers.dpop;
      const checked = await agent.dpop.check({
        proof: typeof proof === 'string' ? proof : null,
        method: 'POST',
        url: `${agent.addresses.issuer}/oauth/token`,
      });
      if (!checked.success) {
        if (checked.error instanceof DpopNonceRequiredError) {
          reply.header('dpop-nonce', checked.error.nonce);
          return sendOAuthError(reply, 400, 'use_dpop_nonce', 'Retry with the nonce in the DPoP-Nonce header.');
        }
        return sendOAuthError(reply, 400, 'invalid_dpop_proof', 'A valid DPoP proof for this request is required.');
      }
      // The nonce for the client's next request, so a renewal or the next poll needs no challenge first.
      reply.header('dpop-nonce', await agent.dpop.currentNonce());
      const result = await issueFor(request, form, checked.value.jkt);
      if (result === null) return sendOAuthError(reply, 400, 'unsupported_grant_type');
      if (countsAsFailedAuthentication(grantType, result)) agent.failedAuthentication.recordFailure(agent.failedAuthentication.clientAddressOf(request));
      if (!result.success) return sendOAuthFailure(reply, result.error);
      return sendTokens(reply, result.value, grantType === TOKEN_EXCHANGE_GRANT);
    });
  });
}
