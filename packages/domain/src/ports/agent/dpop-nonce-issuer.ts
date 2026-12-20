/**
 * Issues and checks the server nonces DPoP proofs must carry (RFC 9449 §8). Stateless: a nonce is
 * derived from a time slot and a secret every API process shares, so any process accepts a nonce
 * another one issued and nothing is stored.
 */
export interface DpopNonceIssuer {
  /**
   * Gives the nonce of the current time slot.
   *
   * @param now - The server's current time.
   * @returns The nonce to send in `DPoP-Nonce`.
   * @throws {Error} Never in practice; listed because every port shares the contract.
   */
  issue(now: Date): Promise<string>;

  /**
   * Tells whether a nonce is still accepted: one of the current or the previous time slot.
   *
   * @param nonce - The nonce a proof carries.
   * @param now - The server's current time.
   * @returns True when the nonce was issued for the current or the previous slot.
   * @throws {Error} Never in practice; listed because every port shares the contract.
   */
  accepts(nonce: string, now: Date): Promise<boolean>;
}
