import { createHmac, timingSafeEqual } from 'node:crypto';
import type { DpopNonceIssuer } from '@asciidocollab/domain';

/** Length of one nonce slot: a nonce is accepted for the slot it was issued in and the next one. */
export const DPOP_NONCE_SLOT_MS = 5 * 60_000;

/** Shortest secret accepted, in bytes. */
const MIN_SECRET_BYTES = 32;

/**
 * Derives DPoP nonces from the time slot and a secret shared by every API process: HMAC-SHA256 of the
 * slot number, base64url. Nothing is stored, and any process accepts a nonce another one issued.
 */
export class HmacDpopNonceIssuer implements DpopNonceIssuer {
  private readonly secret: Buffer;

  /**
   * @param secret - The nonce secret, at least 32 bytes; identical on every API process.
   * @throws {Error} When the secret is shorter than 32 bytes.
   */
  constructor(secret: string | Buffer) {
    this.secret = Buffer.from(secret);
    if (this.secret.length < MIN_SECRET_BYTES) throw new Error('The DPoP nonce secret must be at least 32 bytes');
  }

  /**
   * @param now - The server's current time.
   * @returns The nonce of the slot `now` falls in.
   */
  async issue(now: Date): Promise<string> {
    return this.nonceFor(this.slotOf(now));
  }

  /**
   * @param nonce - The nonce a proof carries.
   * @param now - The server's current time.
   * @returns True for the nonce of the current or the previous slot, compared in constant time.
   */
  async accepts(nonce: string, now: Date): Promise<boolean> {
    const presented = Buffer.from(nonce);
    const slot = this.slotOf(now);
    let accepted = false;
    for (const candidate of [slot, slot - 1]) {
      const expected = Buffer.from(this.nonceFor(candidate));
      if (expected.length === presented.length && timingSafeEqual(expected, presented)) accepted = true;
    }
    return accepted;
  }

  private slotOf(at: Date): number {
    return Math.floor(at.getTime() / DPOP_NONCE_SLOT_MS);
  }

  private nonceFor(slot: number): string {
    return createHmac('sha256', this.secret).update(`dpop-nonce:${slot}`).digest('base64url');
  }
}
