import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { OAUTH_STATE_TTL_MS } from './git-oauth-state';

/** How many hex digits of the binding name the cookie, so attempts in several tabs keep apart. */
const NAME_DIGITS = 16;

function digestOf(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

/**
 * The cookie an attempt's secret is kept in. With HTTPS the `__Host-` prefix makes the browser accept
 * it only from this very host, so a sibling subdomain cannot plant one.
 */
function cookieName(binding: string, secure: boolean): string {
  return `${secure ? '__Host-' : ''}adc_git_oauth_${binding.slice(0, NAME_DIGITS)}`;
}

/**
 * `SameSite=Lax`, unlike the session cookie: the provider sends the browser back with a cross-site
 * top-level navigation, the one cross-site request `Lax` still accompanies and `Strict` does not.
 */
function cookieOptions(secure: boolean) {
  return { path: '/', httpOnly: true, secure, sameSite: 'lax' } as const;
}

/**
 * Ties a guided OAuth attempt to the browser that starts it: leaves a fresh secret in that browser and
 * returns its digest, to be sealed into the attempt's `state`.
 *
 * @param reply - The start step's response, which sets the cookie.
 * @param secure - Whether the deployment serves its cookies over HTTPS only.
 * @returns The digest {@link redeemOAuthBrowserBinding} compares the returning browser's secret with.
 */
export function bindOAuthAttemptToBrowser(reply: FastifyReply, secure: boolean): string {
  const secret = randomBytes(32).toString('base64url');
  const binding = digestOf(secret);
  reply.setCookie(cookieName(binding, secure), secret, {
    ...cookieOptions(secure),
    maxAge: Math.floor(OAUTH_STATE_TTL_MS / 1000),
  });
  return binding;
}

/**
 * Reports whether the browser returning from the provider is the one that started the attempt, and
 * spends the attempt: the cookie is removed whatever the outcome, so the same browser cannot redeem
 * the same `state` a second time, and no other browser ever could.
 *
 * @param request - The callback request.
 * @param reply - Its response, which removes the cookie.
 * @param binding - The digest sealed into the attempt's `state`.
 * @param secure - Whether the deployment serves its cookies over HTTPS only.
 * @returns True when the browser holds the attempt's secret.
 */
export function redeemOAuthBrowserBinding(
  request: FastifyRequest,
  reply: FastifyReply,
  binding: string,
  secure: boolean,
): boolean {
  const name = cookieName(binding, secure);
  const secret = request.cookies[name];
  if (secret === undefined) return false;
  reply.clearCookie(name, cookieOptions(secure));
  const presented = Buffer.from(digestOf(secret));
  const expected = Buffer.from(binding);
  return presented.length === expected.length && timingSafeEqual(presented, expected);
}
