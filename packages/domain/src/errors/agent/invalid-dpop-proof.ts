import { DomainError } from '../domain-error';

/** Which check a DPoP proof failed; for logs and tests, never shown to the agent in more detail than "invalid". */
export type DpopProofFailure =
  | 'missing'
  | 'malformed'
  | 'algorithm'
  | 'signature'
  | 'method'
  | 'url'
  | 'issued_at'
  | 'access_token_hash'
  | 'replayed'
  | 'key_mismatch';

/** Returned when a DPoP proof is absent, malformed, wrongly signed, for another request, or replayed. */
export class InvalidDpopProofError extends DomainError {
  readonly name = 'InvalidDpopProofError';

  /**
   * @param failure - The check the proof failed.
   */
  constructor(public readonly failure: DpopProofFailure) {
    super('The DPoP proof is not valid for this request');
  }
}
