import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/** `sha256=` followed by a 64-digit hex HMAC — the WebSub-style form GitHub and Bitbucket use. */
const HUB_SIGNATURE = /^sha256=([0-9a-f]{64})$/i;

/**
 * Checks a `sha256=<hex>` HMAC-SHA256 signature header over a delivery's raw body, in constant time.
 *
 * @param header - The signature header's value, if present.
 * @param rawBody - The exact bytes the provider signed.
 * @param secret - The webhook's shared secret.
 * @returns True only for a well-formed header whose digest matches.
 */
export function hubSignatureMatches(header: string | undefined, rawBody: Uint8Array, secret: string): boolean {
  const match = header === undefined ? null : HUB_SIGNATURE.exec(header.trim());
  if (match === null) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  const provided = Buffer.from(match[1], 'hex');
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/**
 * Compares a plain shared token (GitLab's `X-Gitlab-Token`) with the secret in constant time. Both
 * are hashed first so the comparison is over equal-length values and leaks neither length.
 *
 * @param provided - The token the delivery carried, if any.
 * @param secret - The webhook's shared secret.
 * @returns True only when the token equals the secret.
 */
export function sharedTokenMatches(provided: string | undefined, secret: string): boolean {
  if (provided === undefined) return false;
  return timingSafeEqual(sha256(provided), sha256(secret));
}
