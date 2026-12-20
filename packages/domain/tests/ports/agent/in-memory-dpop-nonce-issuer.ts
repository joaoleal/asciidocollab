import type { DpopNonceIssuer } from '../../../src/ports/agent/dpop-nonce-issuer';

/** Length of one nonce slot, as the real issuer uses. */
const SLOT_MS = 5 * 60_000;

/** Readable nonces named after their time slot; the current and the previous slot are accepted. */
export class InMemoryDpopNonceIssuer implements DpopNonceIssuer {
  /** @inheritdoc */
  async issue(now: Date): Promise<string> {
    return `nonce-${Math.floor(now.getTime() / SLOT_MS)}`;
  }

  /** @inheritdoc */
  async accepts(nonce: string, now: Date): Promise<boolean> {
    const slot = Math.floor(now.getTime() / SLOT_MS);
    return nonce === `nonce-${slot}` || nonce === `nonce-${slot - 1}`;
  }
}
