import { createHash } from 'node:crypto';
import { InvalidDpopProofError } from '../../../src/errors/agent/invalid-dpop-proof';
import type {
  DpopProofExpectations,
  DpopProofVerifier,
  VerifiedDpopProof,
} from '../../../src/ports/agent/dpop-proof-verifier';
import type { Result } from '../../../src/types/result';

/** The claims of a fake proof: a real proof's header thumbprint and payload, unsigned. */
export interface FakeDpopProofClaims {
  /** Thumbprint the proof stands for. */
  readonly jkt: string;
  /** Unique id. */
  readonly jti: string;
  /** Method. */
  readonly htm: string;
  /** URL. */
  readonly htu: string;
  /** Issue time, in seconds. */
  readonly iat: number;
  /** Server nonce. */
  readonly nonce?: string;
  /** Access token hash. */
  readonly ath?: string;
}

/**
 * Writes a fake proof: the claims as JSON. Only {@link FakeDpopProofVerifier} reads it.
 *
 * @param claims - What the proof says.
 * @returns The proof string to put in the `DPoP` header.
 */
export function fakeDpopProof(claims: FakeDpopProofClaims): string {
  return `fake.${Buffer.from(JSON.stringify(claims)).toString('base64url')}`;
}

/**
 * Computes the `ath` of an access token, as a real agent does.
 *
 * @param accessToken - The token.
 * @returns base64url SHA-256 of the token.
 */
export function accessTokenHash(accessToken: string): string {
  return createHash('sha256').update(accessToken).digest('base64url');
}

/**
 * Reads fake proofs and applies the real verifier's claim checks (method, URL, issue time within 60 s,
 * access token hash); the signature is what the infrastructure adapter adds.
 */
export class FakeDpopProofVerifier implements DpopProofVerifier {
  /** @inheritdoc */
  async verify(proof: string, expected: DpopProofExpectations): Promise<Result<VerifiedDpopProof, InvalidDpopProofError>> {
    if (!proof.startsWith('fake.')) return { success: false, error: new InvalidDpopProofError('malformed') };
    const claims: FakeDpopProofClaims = JSON.parse(Buffer.from(proof.slice(5), 'base64url').toString('utf8'));
    const methods = typeof expected.method === 'string' ? [expected.method] : expected.method;
    if (!methods.includes(claims.htm)) return { success: false, error: new InvalidDpopProofError('method') };
    if (claims.htu !== expected.url) return { success: false, error: new InvalidDpopProofError('url') };
    if (Math.abs(claims.iat * 1000 - expected.now.getTime()) > 60_000) {
      return { success: false, error: new InvalidDpopProofError('issued_at') };
    }
    const wanted = expected.accessToken === undefined ? undefined : accessTokenHash(expected.accessToken);
    if (claims.ath !== wanted) return { success: false, error: new InvalidDpopProofError('access_token_hash') };
    return {
      success: true,
      value: { jkt: claims.jkt, jti: claims.jti, issuedAt: new Date(claims.iat * 1000), nonce: claims.nonce ?? null },
    };
  }
}
