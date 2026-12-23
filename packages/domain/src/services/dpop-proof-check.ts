import { DpopNonceRequiredError } from '../errors/agent/dpop-nonce-required';
import { InvalidDpopProofError } from '../errors/agent/invalid-dpop-proof';
import type { DpopNonceIssuer } from '../ports/agent/dpop-nonce-issuer';
import type { DpopProofVerifier, VerifiedDpopProof } from '../ports/agent/dpop-proof-verifier';
import type { DpopReplayCache } from '../ports/agent/dpop-replay-cache';
import type { Clock } from '../ports/time/clock';
import type { Result } from '../types/result';

/** How far a proof's `iat` may lie from the server's time, either way. */
export const DPOP_PROOF_MAX_AGE_MS = 60_000;

/** The DPoP proof a request carried and what it must match. */
export interface DpopProofInput {
  /** The `DPoP` header, or null when the request carried none. */
  readonly proof: string | null;
  /** The request's HTTP method. */
  readonly method: string;
  /** The request's URL from the server's public address and the path, without query or fragment. */
  readonly url: string;
  /** The access token the request carries, for the `ath` check; omitted at the token endpoint. */
  readonly accessToken?: string;
}

/** A proof another server forwards: it came with one of that server's requests, whichever it was. */
export interface ForwardedDpopProofInput extends Omit<DpopProofInput, 'method'> {
  /** The methods of the requests the forwarding server serves at `url`; the proof's `htm` must be one. */
  readonly methods: readonly string[];
}

/** The ports a proof check reads. */
export interface DpopProofCheckDependencies {
  /** Signature, claims and thumbprint. */
  readonly verifier: DpopProofVerifier;
  /** Server nonces. */
  readonly nonces: DpopNonceIssuer;
  /** Proofs already accepted. */
  readonly replays: DpopReplayCache;
  /** The server's time. */
  readonly clock: Clock;
}

/**
 * Accepts a DPoP proof once: valid for the request, carrying a current server nonce, and never seen
 * before by any API process. The token endpoint and the agent interface both use it, so a proof is
 * judged by one rule wherever it arrives.
 */
export class DpopProofCheck {
  /**
   * @param deps - Verifier, nonce issuer, replay cache and clock.
   */
  constructor(private readonly deps: DpopProofCheckDependencies) {}

  /**
   * Checks a proof, recording it as used when it passes.
   *
   * @param input - The proof and the request it came with.
   * @returns The proof's thumbprint and claims; an invalid-proof error; or a nonce error carrying the
   *   fresh nonce to retry with. A proof refused for its nonce is not recorded, so it never counts as used.
   * @throws {Error} Only on a storage failure.
   */
  async check(input: DpopProofInput): Promise<Result<VerifiedDpopProof, InvalidDpopProofError | DpopNonceRequiredError>> {
    if (input.proof === null || input.proof.length === 0) {
      return { success: false, error: new InvalidDpopProofError('missing') };
    }
    const now = this.deps.clock.now();
    const verified = await this.deps.verifier.verify(input.proof, {
      method: input.method,
      url: input.url,
      now,
      ...(input.accessToken === undefined ? {} : { accessToken: input.accessToken }),
    });
    if (!verified.success) return verified;
    const proof = verified.value;
    if (proof.nonce === null || !(await this.deps.nonces.accepts(proof.nonce, now))) {
      return { success: false, error: new DpopNonceRequiredError(await this.deps.nonces.issue(now)) };
    }
    return this.firstUse(proof);
  }

  /**
   * Checks a proof an agent sent to the MCP server of this instance, which the MCP server forwards with
   * a token exchange: valid for that request and never seen before, recorded as used when it passes. The
   * MCP server issues no nonces, so none is asked for; the proof is no older than 60 seconds all the same.
   *
   * @param input - The proof, the MCP address and the methods of the requests the MCP server serves there.
   * @returns The proof's thumbprint and claims, or why it is refused.
   * @throws {Error} Only on a storage failure.
   */
  async checkForwarded(input: ForwardedDpopProofInput): Promise<Result<VerifiedDpopProof, InvalidDpopProofError>> {
    if (input.proof === null || input.proof.length === 0) {
      return { success: false, error: new InvalidDpopProofError('missing') };
    }
    const verified = await this.deps.verifier.verify(input.proof, {
      method: input.methods,
      url: input.url,
      now: this.deps.clock.now(),
      ...(input.accessToken === undefined ? {} : { accessToken: input.accessToken }),
    });
    if (!verified.success) return verified;
    return this.firstUse(verified.value);
  }

  /**
   * Records a verified proof as used, refusing it when any API process accepted it before.
   *
   * @param proof - The verified proof.
   * @returns The proof, or a `replayed` refusal.
   */
  private async firstUse(proof: VerifiedDpopProof): Promise<Result<VerifiedDpopProof, InvalidDpopProofError>> {
    const expiresAt = new Date(proof.issuedAt.getTime() + DPOP_PROOF_MAX_AGE_MS);
    if (await this.deps.replays.seenBefore(proof.jti, proof.jkt, expiresAt)) {
      return { success: false, error: new InvalidDpopProofError('replayed') };
    }
    return { success: true, value: proof };
  }

  /**
   * Gives the nonce of the current slot, for a server that offers it before the agent asks.
   *
   * @returns The nonce an agent's next proof must carry.
   * @throws {Error} Never in practice.
   */
  async currentNonce(): Promise<string> {
    return this.deps.nonces.issue(this.deps.clock.now());
  }
}
