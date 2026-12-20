import { DomainError } from '../domain-error';

/**
 * Returned when a DPoP proof carries no server nonce or a stale one: the agent retries with the
 * nonce this error carries, which the server sends in `DPoP-Nonce`.
 */
export class DpopNonceRequiredError extends DomainError {
  readonly name = 'DpopNonceRequiredError';

  /**
   * @param nonce - The fresh nonce the agent must put in its next proof.
   */
  constructor(public readonly nonce: string) {
    super('The DPoP proof must carry the server nonce');
  }
}
