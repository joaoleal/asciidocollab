import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AgentOAuthError, AgentRefusedError } from '@asciidocollab/domain';
import type { ClientCredentials, DomainError } from '@asciidocollab/domain';
import type { OAuthErrorCode } from '@asciidocollab/shared';
import { sendOAuthError } from '../../plugins/agent-problem-details';

/** Largest form body an OAuth endpoint reads, in bytes; `authorization_details` is the longest member. */
export const OAUTH_FORM_BODY_LIMIT = 64 * 1024;

/** A parsed form body: each parameter once. */
export type OAuthForm = Readonly<Record<string, string>>;

/**
 * Installs the `application/x-www-form-urlencoded` parser on an OAuth scope. A parameter sent twice is
 * refused, as RFC 6749 §3.1 requires, so a request cannot smuggle a second value past a check.
 *
 * @param scope - The encapsulated OAuth scope.
 */
export function installOAuthFormParser(scope: FastifyInstance): void {
  scope.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { parseAs: 'string', bodyLimit: OAUTH_FORM_BODY_LIMIT },
    (_request, body, done) => {
      const form: Record<string, string> = {};
      for (const [name, value] of new URLSearchParams(typeof body === 'string' ? body : body.toString('utf8'))) {
        if (Object.hasOwn(form, name)) {
          done(Object.assign(new Error(`The ${name} parameter is repeated`), { statusCode: 400 }), undefined);
          return;
        }
        form[name] = value;
      }
      done(null, form);
    },
  );
}

/**
 * Reads the form body a route received.
 *
 * @param request - The OAuth request.
 * @returns The parameters, or an empty form when the body was not a form.
 */
export function formOf(request: FastifyRequest): OAuthForm {
  const { body } = request;
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return {};
  const form: Record<string, string> = {};
  for (const [name, value] of Object.entries(body)) if (typeof value === 'string') form[name] = value;
  return form;
}

/**
 * Reads how a client identified itself: `client_secret_basic` (RFC 6749 §2.3.1, URL-encoded id and
 * secret) or `client_id`/`client_secret` in the form; both at once is refused.
 *
 * @param request - The OAuth request.
 * @param form - Its form body.
 * @returns The credentials, or null when none or both methods were used, or the header is malformed.
 */
export function clientCredentialsOf(request: FastifyRequest, form: OAuthForm): ClientCredentials | null {
  const header = request.headers.authorization;
  if (header?.startsWith('Basic ')) {
    if (form['client_secret'] !== undefined) return null;
    const decoded = Buffer.from(header.slice('Basic '.length), 'base64').toString('utf8');
    const separator = decoded.indexOf(':');
    if (separator < 1) return null;
    try {
      const clientId = decodeURIComponent(decoded.slice(0, separator));
      if (form['client_id'] !== undefined && form['client_id'] !== clientId) return null;
      return { clientId, clientSecret: decodeURIComponent(decoded.slice(separator + 1)) };
    } catch {
      return null;
    }
  }
  const clientId = form['client_id'];
  if (clientId === undefined || clientId === '') return null;
  return { clientId, clientSecret: form['client_secret'] ?? null };
}

/**
 * Answers an OAuth use case's error result on a JSON endpoint: `invalid_client` as 401 with a Basic
 * challenge, the instance refusal as 403 `access_denied`, a paused grant as 503, every other OAuth error as 400.
 *
 * @param reply - Fastify reply the answer is sent on.
 * @param error - The use case's error.
 * @returns The sent reply.
 */
export function sendOAuthFailure(reply: FastifyReply, error: DomainError): FastifyReply {
  if (error instanceof AgentRefusedError) return sendOAuthError(reply, 403, 'access_denied', 'Agents are turned off on this instance.');
  if (!(error instanceof AgentOAuthError)) return sendOAuthError(reply, 400, 'invalid_request');
  if (error.code === 'invalid_client') {
    reply.header('www-authenticate', 'Basic realm="asciidocollab"');
    return sendOAuthError(reply, 401, 'invalid_client', error.description);
  }
  if (error.code === 'temporarily_unavailable') return sendOAuthError(reply, 503, error.code, error.description);
  // `invalid_code` belongs to the device page, which never reaches here.
  const code: OAuthErrorCode = error.code === 'invalid_code' ? 'invalid_request' : error.code;
  return sendOAuthError(reply, 400, code, error.description);
}

/**
 * Builds the `config.rateLimit` of an OAuth route from its configured pair.
 *
 * @param limit - The endpoint's `rateLimitMax` and `rateLimitWindow`.
 * @param limit.rateLimitMax - Requests allowed per window.
 * @param limit.rateLimitWindow - The window, in milliseconds.
 * @returns The route option.
 */
export function routeRateLimit(limit: { rateLimitMax: number; rateLimitWindow: number }): { max: number; timeWindow: number } {
  return { max: limit.rateLimitMax, timeWindow: limit.rateLimitWindow };
}

/**
 * Counts a failed client authentication against the request's address, as the token endpoint does, so
 * guessing client secrets on any endpoint that checks them ends in the same lockout.
 *
 * @param request - The request whose client failed to authenticate.
 * @param error - The use case's error; only `invalid_client` counts.
 */
export function recordFailedClientAuthentication(request: FastifyRequest, error: DomainError): void {
  if (!(error instanceof AgentOAuthError) || error.code !== 'invalid_client') return;
  const counter = request.server.agent.failedAuthentication;
  counter.recordFailure(counter.clientAddressOf(request));
}
