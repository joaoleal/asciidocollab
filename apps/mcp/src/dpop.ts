import { createHash, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto';
import type { KeyObject } from 'node:crypto';

/** The MCP server's own DPoP key. */
export interface DpopKey {
  /** Signs the proofs; never leaves this process. */
  readonly privateKey: KeyObject;
  /** The public key every proof carries. */
  readonly publicJwk: { readonly kty: string; readonly crv: string; readonly x: string; readonly y: string };
  /** Its RFC 7638 SHA-256 thumbprint. */
  readonly thumbprint: string;
}

/** What one proof is made for. */
export interface ProofRequest {
  /** HTTP method. */
  readonly method: string;
  /** Request URL; its query and fragment are left out of the proof. */
  readonly url: string;
  /** The access token the request carries, hashed into `ath`. */
  readonly accessToken?: string;
  /** The server nonce, when one is known. */
  readonly nonce?: string;
  /** The time of signing, in epoch milliseconds. */
  readonly now: number;
}

/** What a proof must say for the request it came with. */
export interface ProofExpectations {
  /** HTTP method. */
  readonly method: string;
  /** This server's public URL for the request. */
  readonly url: string;
  /** The access token the request carries. */
  readonly accessToken: string;
  /** The time of the check, in epoch milliseconds. */
  readonly now: number;
}

/** The outcome of checking a proof. */
export type ProofVerification =
  | { readonly ok: true; readonly jkt: string; readonly jti: string; readonly issuedAt: number }
  | { readonly ok: false; readonly reason: string };

/** How far a proof's `iat` may lie from this server's time, either way. */
export const PROOF_MAX_SKEW_MS = 60_000;

/** Longest `jti` accepted, so the replay memory cannot be filled with huge keys. */
const MAX_JTI_LENGTH = 256;

/** The algorithms an agent's proof may use: asymmetric, never `none` nor HMAC. */
const ALGORITHMS = new Set(['ES256', 'EdDSA']);

/** JWK members that only a private or symmetric key has. */
const PRIVATE_MEMBERS = ['d', 'k', 'p', 'q', 'dp', 'dq', 'qi'];

/**
 * Encodes text or bytes as base64url without padding.
 *
 * @param value - What to encode.
 * @returns The encoding.
 */
function base64url(value: string | Buffer): string {
  return Buffer.from(value).toString('base64url');
}

/**
 * Computes the RFC 7638 SHA-256 thumbprint of a public key: its required members, in lexical order.
 *
 * @param jwk - An `EC` or `OKP` public key.
 * @returns The thumbprint, or null for any other key.
 */
function thumbprintOf(jwk: Record<string, unknown>): string | null {
  const { kty, crv, x, y } = jwk;
  let members: Record<string, unknown>;
  if (kty === 'EC' && typeof crv === 'string' && typeof x === 'string' && typeof y === 'string') members = { crv, kty, x, y };
  else if (kty === 'OKP' && typeof crv === 'string' && typeof x === 'string') members = { crv, kty, x };
  else return null;
  return createHash('sha256').update(JSON.stringify(members)).digest('base64url');
}

/**
 * Removes the query and fragment of a URL, and normalises it as RFC 9449 §4.3 compares `htu`.
 *
 * @param value - An absolute URL.
 * @returns Scheme, host and path, or null when it is not an absolute http(s) URL.
 */
function htuOf(value: string): string | null {
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  return `${url.protocol}//${url.host}${url.pathname}`;
}

/**
 * Hashes an access token into the `ath` claim.
 *
 * @param accessToken - The token the request carries.
 * @returns The base64url SHA-256 of the token.
 */
function accessTokenHash(accessToken: string): string {
  return createHash('sha256').update(accessToken, 'utf8').digest('base64url');
}

/**
 * Generates this process's P-256 key. It lives in memory only and is new at every start, so an
 * agent-interface token this server held cannot be used by anything after it stops.
 *
 * @returns The key, its public JWK and its thumbprint.
 */
export function generateDpopKey(): DpopKey {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { kty, crv, x, y } = publicKey.export({ format: 'jwk' });
  if (kty === undefined || crv === undefined || x === undefined || y === undefined) throw new Error('P-256 key without coordinates');
  const publicJwk = { kty, crv, x, y };
  const thumbprint = thumbprintOf(publicJwk);
  if (thumbprint === null) throw new Error('P-256 key without a thumbprint');
  return { privateKey, publicJwk, thumbprint };
}

/**
 * Signs an ES256 DPoP proof (RFC 9449 §4.2) for one request with this server's key.
 *
 * @param key - This server's key.
 * @param request - Method, URL, token, nonce and time of the request.
 * @returns The compact JWS for the `DPoP` header.
 * @throws {Error} When the URL is not an absolute http(s) URL.
 */
export function signDpopProof(key: DpopKey, request: ProofRequest): string {
  const htu = htuOf(request.url);
  if (htu === null) throw new Error('A DPoP proof needs an absolute http(s) URL');
  const header = base64url(JSON.stringify({ typ: 'dpop+jwt', alg: 'ES256', jwk: key.publicJwk }));
  const payload = base64url(
    JSON.stringify({
      jti: randomUUID(),
      htm: request.method,
      htu,
      iat: Math.floor(request.now / 1000),
      ...(request.nonce === undefined ? {} : { nonce: request.nonce }),
      ...(request.accessToken === undefined ? {} : { ath: accessTokenHash(request.accessToken) }),
    }),
  );
  const signature = sign('sha256', Buffer.from(`${header}.${payload}`), { key: key.privateKey, dsaEncoding: 'ieee-p1363' });
  return `${header}.${payload}.${base64url(signature)}`;
}

/**
 * Decodes one base64url JSON segment of a JWS.
 *
 * @param segment - The header or payload part of the compact JWS.
 * @returns The object, or null when it is not a JSON object.
 */
function jsonSegment(segment: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
    return Object.fromEntries(Object.entries(value));
  } catch {
    return null;
  }
}

/**
 * Checks a JWS signature against the public key in its header.
 *
 * @param alg - `ES256` or `EdDSA`.
 * @param jwk - The header's public key.
 * @param signingInput - Header and payload segments, joined by a dot.
 * @param signature - The decoded signature.
 * @returns True when the signature is valid for that key.
 */
function signatureHolds(alg: string, jwk: Record<string, unknown>, signingInput: string, signature: Buffer): boolean {
  try {
    const key = createPublicKey({ key: Object.fromEntries(Object.entries(jwk).map(([name, value]) => [name, String(value)])), format: 'jwk' });
    if (alg === 'ES256') {
      if (jwk['kty'] !== 'EC' || jwk['crv'] !== 'P-256') return false;
      return verify('sha256', Buffer.from(signingInput), { key, dsaEncoding: 'ieee-p1363' }, signature);
    }
    if (jwk['kty'] !== 'OKP' || jwk['crv'] !== 'Ed25519') return false;
    return verify(null, Buffer.from(signingInput), key, signature);
  } catch {
    return false;
  }
}

/**
 * Verifies the DPoP proof an agent sent with an MCP request (RFC 9449 §4.3): `typ`, an `ES256` or
 * `EdDSA` signature by the public key in its header, `htm`, `htu` against this server's public URL,
 * `iat` within 60 seconds, a `jti`, and `ath` of the token the request carries. The proof is also
 * forwarded to the authorization server whenever a token is exchanged, which checks it again and
 * remembers its `jti` for every process.
 *
 * @param proof - The `DPoP` header.
 * @param expected - The request it came with.
 * @returns The key thumbprint, id and issue time, or why the proof is refused.
 */
export function verifyDpopProof(proof: string, expected: ProofExpectations): ProofVerification {
  const parts = proof.split('.');
  const [headerSegment, payloadSegment, signatureSegment] = parts;
  if (parts.length !== 3 || headerSegment === undefined || payloadSegment === undefined || signatureSegment === undefined) {
    return { ok: false, reason: 'malformed' };
  }
  const header = jsonSegment(headerSegment);
  const claims = jsonSegment(payloadSegment);
  if (header === null || claims === null || header['typ'] !== 'dpop+jwt') return { ok: false, reason: 'malformed' };
  const alg = header['alg'];
  const jwk = header['jwk'];
  if (typeof alg !== 'string' || !ALGORITHMS.has(alg)) return { ok: false, reason: 'algorithm' };
  if (jwk === null || typeof jwk !== 'object' || Array.isArray(jwk)) return { ok: false, reason: 'malformed' };
  const publicJwk = Object.fromEntries(Object.entries(jwk));
  if (PRIVATE_MEMBERS.some((member) => member in publicJwk)) return { ok: false, reason: 'malformed' };
  const jkt = thumbprintOf(publicJwk);
  if (jkt === null) return { ok: false, reason: 'malformed' };
  if (!signatureHolds(alg, publicJwk, `${headerSegment}.${payloadSegment}`, Buffer.from(signatureSegment, 'base64url'))) {
    return { ok: false, reason: 'signature' };
  }
  const { jti, htm, htu, iat, ath } = claims;
  if (typeof jti !== 'string' || jti.length === 0 || jti.length > MAX_JTI_LENGTH) return { ok: false, reason: 'malformed' };
  if (htm !== expected.method) return { ok: false, reason: 'method' };
  const claimed = typeof htu === 'string' ? htuOf(htu) : null;
  if (claimed === null || claimed !== htuOf(expected.url)) return { ok: false, reason: 'url' };
  if (typeof iat !== 'number' || !Number.isFinite(iat) || Math.abs(iat * 1000 - expected.now) > PROOF_MAX_SKEW_MS) {
    return { ok: false, reason: 'issued_at' };
  }
  if (ath !== accessTokenHash(expected.accessToken)) return { ok: false, reason: 'access_token_hash' };
  return { ok: true, jkt, jti, issuedAt: iat * 1000 };
}
