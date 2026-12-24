import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AgentClientNotApprovedError, AgentOAuthError, UserId } from '@asciidocollab/domain';
import type { AuthorizationQuery, DomainError } from '@asciidocollab/domain';
import { hasVerifiedEmail } from '../../plugins/require-email-verified';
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

/** The error page's whole look, kept small because the page may load nothing. */
const PAGE_STYLE =
  ':root{color-scheme:light dark}body{max-width:32rem;margin:20vh auto 0;padding:0 1.5rem;font:1rem/1.5 system-ui,sans-serif}' +
  'h1{font-size:1.25rem}small{opacity:.7}';

/** The pages load nothing, run nothing and cannot be framed; the one style is allowed by its hash. */
const PAGE_HEADERS = {
  'cache-control': 'no-store',
  'content-security-policy': `default-src 'none'; style-src 'sha256-${createHash('sha256').update(PAGE_STYLE).digest('base64')}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
} as const;

/**
 * Shows an authorization error to the person in the browser. The client is never redirected to: its
 * identity or redirect URI may be what is wrong.
 *
 * @param reply - Fastify reply the answer is sent on.
 * @param status - 400 for a bad request, 403 while agents are off or for a request that opens no page.
 * @param code - The OAuth error code.
 * @param description - What went wrong, in a sentence.
 * @returns The sent reply.
 */
function errorPage(reply: FastifyReply, status: number, code: string, description: string): FastifyReply {
  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">` +
    `<title>Agent authorization failed</title><style>${PAGE_STYLE}</style></head>` +
    `<body><h1>The agent could not be authorized</h1><p>${escapeHtml(description)}</p>` +
    `<p><small>Error code: <code>${escapeHtml(code)}</code></small></p></body></html>`;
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
 * Refuses a request the browser says is not for a page the person sees: only such a page may start a connection. A
 * client that sends no such header is judged by the rest of the request. As the route's own `onRequest` it runs before
 * the limit counts, so a web page full of images of this address cannot use up its visitors' allowance.
 *
 * @param request - The arriving request.
 * @param reply - Fastify reply the refusal is sent on.
 * @returns The sent error page, or nothing for a request to go on with.
 */
async function refuseUnseenLoad(request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> {
  const { 'sec-fetch-dest': destination } = request.headers;
  if (destination === undefined || destination === 'document') return undefined;
  return errorPage(reply, 403, 'invalid_request', 'This address only works when it is opened as a page of its own.');
}

/**
 * Registers `GET /oauth/authorize`: a person not signed in is sent to sign in and back, and a signed-in
 * person who has not confirmed their email to the page that asks them to, which keeps the request. A
 * confirmed person's request is validated and, when valid, the browser goes to the consent page with the request
 * id. An invalid request is shown as an error page and never redirected to the client. For a program no administrator
 * has approved, known or not, the browser goes to our own page that says so and offers to ask for it: anything on the
 * internet can send a browser here, so opening this address stores nothing. An image, frame or script that names it is
 * refused before anything else, the count of the address's requests included.
 *
 * @param app - The Fastify instance.
 */
export async function oauthAuthorizeRoute(app: FastifyInstance): Promise<void> {
  const config = { rateLimit: routeRateLimit(app.config.agent.oauth.authorize) };
  app.get('/oauth/authorize', { onRequest: refuseUnseenLoad, config }, async (request, reply) => {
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
    const started = await agent.startAuthorization.execute(query, UserId.create(userId));
    if (!started.success && started.error instanceof AgentClientNotApprovedError) {
      const address = `${agent.addresses.issuer}/agent-request?client_id=${encodeURIComponent(started.error.clientId)}`;
      return reply.header('cache-control', 'no-store').redirect(address, 302);
    }
    if (!started.success) return failurePage(reply, started.error);
    return reply
      .header('cache-control', 'no-store')
      .redirect(`${agent.addresses.issuer}/agent-consent?requestId=${encodeURIComponent(started.value.requestId)}`, 302);
  });
}
