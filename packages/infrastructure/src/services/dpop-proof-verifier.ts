import { createHash } from 'node:crypto';
import { InvalidDpopProofError } from '@asciidocollab/domain';
import type {
  DpopProofExpectations,
  DpopProofFailure,
  DpopProofVerifier,
  Result,
  VerifiedDpopProof,
} from '@asciidocollab/domain';

/** The only signature algorithms a proof may use: asymmetric, and neither `none` nor HMAC. */
export const DPOP_ALGORITHMS: readonly string[] = ['ES256', 'EdDSA'];

/** How far a proof's `iat` may lie from the server's time, either way. */
const MAX_SKEW_MS = 60_000;

/** Longest `jti` accepted, so the replay cache cannot be filled with huge keys. */
const MAX_JTI_LENGTH = 256;

/** The parts of `jose` this adapter uses. */
type Jose = typeof import('jose', { with: { 'resolution-mode': 'import' } });

let joseModule: Promise<Jose> | undefined;

/**
 * Loads `jose` once. It is published as ECMAScript modules only and this package builds as CommonJS,
 * so it is reached through a dynamic import, which Node supports natively (as `apps/api` does for
 * `archiver`).
 *
 * @returns The `jose` module.
 */
function loadJose(): Promise<Jose> {
  joseModule ??= import('jose');
  return joseModule;
}

/** The payload claims a proof must carry, read without trusting their types. */
interface ProofClaims {
  readonly jti: string;
  readonly htm: string;
  readonly htu: string;
  readonly iat: number;
  readonly nonce: string | null;
  readonly ath: string | null;
}

/**
 * Builds a failed result.
 *
 * @param failure - The check the proof failed.
 * @returns A failed verification carrying the failure.
 */
function refuse(failure: DpopProofFailure): Result<VerifiedDpopProof, InvalidDpopProofError> {
  return { success: false, error: new InvalidDpopProofError(failure) };
}

/**
 * Reads an optional string claim.
 *
 * @param payload - The decoded payload.
 * @param name - The claim.
 * @returns The string, null when absent, or undefined when present with another type.
 */
function optionalString(payload: object, name: string): string | null | undefined {
  const value: unknown = Reflect.get(payload, name);
  if (value === undefined) return null;
  return typeof value === 'string' ? value : undefined;
}

/**
 * Checks the payload's claim types.
 *
 * @param payload - The decoded payload.
 * @returns The claims, or null when one is missing or mistyped.
 */
function readClaims(payload: unknown): ProofClaims | null {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const jti: unknown = Reflect.get(payload, 'jti');
  const htm: unknown = Reflect.get(payload, 'htm');
  const htu: unknown = Reflect.get(payload, 'htu');
  const iat: unknown = Reflect.get(payload, 'iat');
  const nonce = optionalString(payload, 'nonce');
  const ath = optionalString(payload, 'ath');
  if (typeof jti !== 'string' || jti.length === 0 || jti.length > MAX_JTI_LENGTH) return null;
  if (typeof htm !== 'string' || typeof htu !== 'string' || typeof iat !== 'number' || !Number.isFinite(iat)) return null;
  if (nonce === undefined || ath === undefined) return null;
  return { jti, htm, htu, iat, nonce, ath };
}

/**
 * Normalises a URL for the `htu` comparison (RFC 9449 §4.3): scheme and host lower-cased, default port
 * dropped, dot segments resolved, query and fragment ignored.
 *
 * @param value - An absolute URL.
 * @returns The comparable form, or null when the value is not an absolute http(s) URL.
 */
export function normaliseHtu(value: string): string | null {
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  return `${url.protocol}//${url.host}${url.pathname}`;
}

/**
 * Computes the `ath` claim an access token requires: base64url SHA-256 of the token.
 *
 * @param accessToken - The token the request carries.
 * @returns The expected `ath`.
 */
function accessTokenHash(accessToken: string): string {
  return createHash('sha256').update(accessToken, 'utf8').digest('base64url');
}

/**
 * Tells whether a header's embedded key is a public asymmetric key; a private member or a symmetric
 * key is refused, so a proof can never be "signed" with a shared secret.
 *
 * @param jwk - The `jwk` header member.
 * @returns True for an `EC` or `OKP` public key.
 */
function isPublicAsymmetricKey(jwk: unknown): jwk is Record<string, unknown> {
  if (jwk === null || typeof jwk !== 'object' || Array.isArray(jwk)) return false;
  const kty: unknown = Reflect.get(jwk, 'kty');
  if (kty !== 'EC' && kty !== 'OKP') return false;
  return !['d', 'k', 'p', 'q', 'dp', 'dq', 'qi'].some((member) => Reflect.has(jwk, member));
}

/**
 * Verifies DPoP proofs (RFC 9449) with `jose`: signature against the embedded public key, `ES256` or
 * `EdDSA` only, `typ: dpop+jwt`, `htm`, normalised `htu`, `iat` within 60 seconds, `ath`; and the key's
 * RFC 7638 thumbprint. Every failure is a typed result; nothing about the proof is logged.
 */
export class JoseDpopProofVerifier implements DpopProofVerifier {
  /**
   * @param proof - The compact JWS from the `DPoP` header.
   * @param expected - The method, URL, time and access token of the request.
   * @returns The thumbprint and claims, or why the proof is refused.
   * @throws {Error} Never for a bad proof.
   */
  async verify(proof: string, expected: DpopProofExpectations): Promise<Result<VerifiedDpopProof, InvalidDpopProofError>> {
    const jose = await loadJose();
    let header: ReturnType<Jose['decodeProtectedHeader']>;
    try {
      header = jose.decodeProtectedHeader(proof);
    } catch {
      return refuse('malformed');
    }
    if (header.typ !== 'dpop+jwt') return refuse('malformed');
    if (header.alg === undefined || !DPOP_ALGORITHMS.includes(header.alg)) return refuse('algorithm');
    if (!isPublicAsymmetricKey(header.jwk)) return refuse('malformed');
    let payload: unknown;
    try {
      const key = await jose.importJWK(header.jwk, header.alg);
      const verified = await jose.compactVerify(proof, key, { algorithms: [...DPOP_ALGORITHMS] });
      payload = JSON.parse(new TextDecoder().decode(verified.payload));
    } catch {
      return refuse('signature');
    }
    const claims = readClaims(payload);
    if (claims === null) return refuse('malformed');
    if (!methodsOf(expected).includes(claims.htm)) return refuse('method');
    const htu = normaliseHtu(claims.htu);
    if (htu === null || htu !== normaliseHtu(expected.url)) return refuse('url');
    if (Math.abs(claims.iat * 1000 - expected.now.getTime()) > MAX_SKEW_MS) return refuse('issued_at');
    const wantedAth = expected.accessToken === undefined ? null : accessTokenHash(expected.accessToken);
    if (claims.ath !== wantedAth) return refuse('access_token_hash');
    const jkt = await jose.calculateJwkThumbprint(header.jwk, 'sha256');
    return {
      success: true,
      value: { jkt, jti: claims.jti, issuedAt: new Date(claims.iat * 1000), nonce: claims.nonce },
    };
  }
}

/** Lists the methods a proof may name: the request's own, or any of those a forwarding server serves. */
function methodsOf(expected: DpopProofExpectations): readonly string[] {
  return typeof expected.method === 'string' ? [expected.method] : expected.method;
}
