import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** Bytes of randomness in every token, code and secret the authorization server issues (256 bits). */
export const AGENT_CREDENTIAL_BYTES = 32;

/** RFC 7636 code verifier: 43 to 128 unreserved characters. */
const PKCE_VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;

/** An S256 code challenge: base64url of a SHA-256 digest. */
const SHA256_BASE64URL = /^[A-Za-z0-9_-]{43}$/;

/**
 * Makes a new opaque credential: a token, a code or a client secret.
 *
 * @returns 256 random bits, base64url.
 */
export function newCredential(): string {
  return randomBytes(AGENT_CREDENTIAL_BYTES).toString('base64url');
}

/**
 * Hashes a credential for storage; only this hash is ever stored.
 *
 * @param credential - The token, code or secret as issued or presented.
 * @returns Hex SHA-256.
 */
export function hashCredential(credential: string): string {
  return createHash('sha256').update(credential, 'utf8').digest('hex');
}

/**
 * Compares two strings in time that does not depend on where they differ.
 *
 * @param presented - What the caller sent.
 * @param expected - What it must equal.
 * @returns True when equal. Both are hashed first, so their lengths leak nothing either.
 */
export function constantTimeEquals(presented: string, expected: string): boolean {
  const left = createHash('sha256').update(presented, 'utf8').digest();
  const right = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(left, right) && presented.length === expected.length;
}

/**
 * Checks a presented client secret against its stored hash, in constant time.
 *
 * @param secret - The secret the client sent.
 * @param secretHash - The stored hex SHA-256.
 * @returns True when the secret hashes to the stored value.
 */
export function secretMatches(secret: string, secretHash: string): boolean {
  return constantTimeEquals(hashCredential(secret), secretHash);
}

/**
 * Tells whether a string can be a PKCE code verifier.
 *
 * @param verifier - The `code_verifier` sent.
 * @returns True for 43 to 128 unreserved characters.
 */
export function isPkceVerifier(verifier: string): boolean {
  return PKCE_VERIFIER.test(verifier);
}

/**
 * Tells whether a string has the shape of a SHA-256 base64url value an S256 challenge has.
 *
 * @param value - The candidate.
 * @returns True for 43 base64url characters.
 */
export function isSha256Base64url(value: string): boolean {
  return SHA256_BASE64URL.test(value);
}

/**
 * Checks a PKCE verifier against the S256 challenge sent at authorization (RFC 7636 §4.6).
 *
 * @param verifier - The `code_verifier` sent with the code.
 * @param challenge - The `code_challenge` stored with the code.
 * @returns True when base64url(SHA-256(verifier)) equals the challenge.
 */
export function pkceMatches(verifier: string, challenge: string): boolean {
  if (!isPkceVerifier(verifier)) return false;
  return constantTimeEquals(createHash('sha256').update(verifier, 'ascii').digest('base64url'), challenge);
}
