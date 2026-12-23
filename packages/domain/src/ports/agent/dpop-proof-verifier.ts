import type { Result } from '../../types/result';
import type { InvalidDpopProofError } from '../../errors/agent/invalid-dpop-proof';

/** What a DPoP proof must say for the request it came with. */
export interface DpopProofExpectations {
  /**
   * The request's HTTP method, compared with the proof's `htm`; or, for a proof forwarded from another
   * server, the methods of the requests that server serves, one of which the proof's `htm` must be.
   */
  readonly method: string | readonly string[];
  /**
   * The request's URL as the server's own public address names it (never request headers), without
   * query or fragment; compared with the proof's `htu` after both are normalised.
   */
  readonly url: string;
  /** The server's current time; the proof's `iat` must lie within 60 seconds of it. */
  readonly now: Date;
  /**
   * The access token the request carries, when it carries one: the proof's `ath` must then be the
   * base64url SHA-256 of it. Without a token the proof must carry no `ath`.
   */
  readonly accessToken?: string;
}

/** The facts a valid proof establishes. */
export interface VerifiedDpopProof {
  /** RFC 7638 SHA-256 thumbprint of the public key the proof was signed with (`jkt`). */
  readonly jkt: string;
  /** The proof's unique id, remembered so the proof is accepted once. */
  readonly jti: string;
  /** When the agent says it made the proof. */
  readonly issuedAt: Date;
  /** The server nonce the proof carries, or null when it carries none. */
  readonly nonce: string | null;
}

/**
 * Checks a DPoP proof JWT (RFC 9449) against the request it came with: the signature against the key
 * embedded in its header, a permitted asymmetric algorithm (`none` and symmetric ones are refused), the
 * `dpop+jwt` type, `htm`, `htu`, `iat` within 60 seconds and `ath`; and computes the key's thumbprint.
 * The nonce and the replay check are separate ports, because they depend on server state.
 */
export interface DpopProofVerifier {
  /**
   * Verifies one proof.
   *
   * @param proof - The compact JWS from the `DPoP` header.
   * @param expected - The method, URL, time and access token of the request.
   * @returns The thumbprint, id, issue time and nonce, or why the proof is refused.
   * @throws {Error} Never for a bad proof; only on an unexpected failure of the cryptography.
   */
  verify(proof: string, expected: DpopProofExpectations): Promise<Result<VerifiedDpopProof, InvalidDpopProofError>>;
}
