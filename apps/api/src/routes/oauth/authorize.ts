import type { FastifyInstance, FastifyReply } from 'fastify';
import { AgentOAuthError, UserId } from '@asciidocollab/domain';
import type { AuthorizationQuery, DomainError } from '@asciidocollab/domain';
import { hasVerifiedEmail } from '../../plugins/require-email-verified';
import { requestContextFrom } from '../../lib/request-context';
import { routeRateLimit } from './oauth-http';
import '../../types/session';

/** The query parameters of `GET /oauth/authorize`, by their wire names. */
const QUERY_NAMES: Readonly<Record<string, keyof AuthorizationQuery>> = {
  response_type: 'responseType',
  client_id: 'clientId',
  redirect_uri: 'redirectUri',
  scope: 'scope',
  state: 'state',
  code_challenge: 'codeChallenge',
  code_challenge_method: 'codeChallengeMethod',
  resource: 'resource',
  authorization_details: 'authorizationDetails',
};

/**
 * Escapes text for an HTML page.
 *
 * @param text - Plain text.
 * @returns The text with `& < > " '` escaped.
 */
function escapeHtml(text: string): string {
  return text.replaceAll(/[&<>"']/g, (character) => `&#${character.codePointAt(0)};`);
}

/** The pages load nothing, run nothing and cannot be framed. */
const PAGE_HEADERS = {
  'cache-control': 'no-store',
  'content-security-policy': "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
} as const;

/** What the page says of a program no administrator has approved, whether it is new, waiting or suspended. */
const NOT_APPROVED = { title: 'Program not approved', heading: 'An administrator must approve this program' } as const;

/** What the page says of any other refusal. */
const FAILED = { title: 'Agent authorization failed', heading: 'The agent could not be authorized' } as const;

/**
 * Shows an authorization error to the person in the browser. The client is never redirected to: its
 * identity or redirect URI may be what is wrong.
 *
 * @param reply - Fastify reply the answer is sent on.
 * @param status - 400 for a bad request, 403 while agents are off.
 * @param code - The OAuth error code.
 * @param description - What went wrong, in a sentence.
 * @returns The sent reply.
 */
function errorPage(reply: FastifyReply, status: number, code: string, description: string): FastifyReply {
  const { title, heading } = code === 'unauthorized_client' ? NOT_APPROVED : FAILED;
  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head>` +
    `<body><h1>${heading}</h1><p>${escapeHtml(description)}</p><p><code>${escapeHtml(code)}</code></p></body></html>`;
  return reply.status(status).headers(PAGE_HEADERS).type('text/html; charset=utf-8').send(html);
}

/**
 * Shows a use case's error as a page.
 *
 * @param reply - Fastify reply the answer is sent on.
 * @param error - The use case's error.
 * @returns The sent reply.
 */
function failurePage(reply: FastifyReply, error: DomainError): FastifyReply {
  if (error instanceof AgentOAuthError) return errorPage(reply, 400, error.code, error.description);
  return errorPage(reply, 403, 'access_denied', 'Agents are turned off on this instance.');
}

/**
 * Registers `GET /oauth/authorize`: a person not signed in is sent to sign in and back, and a signed-in
 * person who has not confirmed their email to the page that asks them to, which keeps the request. A
 * confirmed person's request is validated and, when valid, the browser goes to the consent page with the request
 * id. An invalid request is shown as an error page and never redirected to the client. A program nobody knows is
 * recorded for an administrator when it names its ID page, and its person is told to wait for the approval.
 *
 * @param app - The Fastify instance.
 */
export async function oauthAuthorizeRoute(app: FastifyInstance): Promise<void> {
  app.get('/oauth/authorize', { config: { rateLimit: routeRateLimit(app.config.agent.oauth.authorize) } }, async (request, reply) => {
    const { agent } = request.server;
    const { userId } = request.session;
    if (userId === undefined) {
      return reply.redirect(`${agent.addresses.issuer}/login?redirect=${encodeURIComponent(request.url)}`, 302);
    }
    // Signing in again cannot help a person who has not confirmed their email; the page that asks them to
    // keeps the request, so they can come back to it once they have.
    if (!(await hasVerifiedEmail(request))) {
      return reply.redirect(`${agent.addresses.issuer}/verify-email-required?redirect=${encodeURIComponent(request.url)}`, 302);
    }
    const raw = request.query;
    const query: Record<string, string> = {};
    if (raw !== null && typeof raw === 'object') {
      for (const [name, value] of Object.entries(raw)) {
        const key = QUERY_NAMES[name];
        if (key === undefined) continue;
        if (typeof value !== 'string') return errorPage(reply, 400, 'invalid_request', `The ${name} parameter is repeated.`);
        query[key] = value;
      }
    }
    const started = await agent.startAuthorization.execute(query, UserId.create(userId), requestContextFrom(request));
    if (!started.success) return failurePage(reply, started.error);
    return reply
      .header('cache-control', 'no-store')
      .redirect(`${agent.addresses.issuer}/agent-consent?requestId=${encodeURIComponent(started.value.requestId)}`, 302);
  });
}
