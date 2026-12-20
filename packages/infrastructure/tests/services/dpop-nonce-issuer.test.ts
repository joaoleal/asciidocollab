import { HmacDpopNonceIssuer } from '../../src/services/dpop-nonce-issuer';

const SECRET = 'a-nonce-secret-of-at-least-thirty-two-bytes';
const START = new Date('2026-12-20T12:00:00.000Z');

/**
 * Moves a time by minutes.
 *
 * @param minutes - How far.
 * @returns The new time.
 */
function after(minutes: number): Date {
  return new Date(START.getTime() + minutes * 60_000);
}

describe('HmacDpopNonceIssuer', () => {
  it('accepts its nonce in the issuing slot and the next one, and refuses it after', async () => {
    const issuer = new HmacDpopNonceIssuer(SECRET);
    const nonce = await issuer.issue(START);
    expect(await issuer.accepts(nonce, after(4))).toBe(true);
    expect(await issuer.accepts(nonce, after(9))).toBe(true);
    expect(await issuer.accepts(nonce, after(10))).toBe(false);
  });

  it('gives the same nonce to every process sharing the secret, and another under another secret', async () => {
    const nonce = await new HmacDpopNonceIssuer(SECRET).issue(START);
    expect(await new HmacDpopNonceIssuer(SECRET).accepts(nonce, START)).toBe(true);
    expect(await new HmacDpopNonceIssuer(`${SECRET}-other`).accepts(nonce, START)).toBe(false);
  });

  it('refuses a made-up nonce, including one of another length', async () => {
    const issuer = new HmacDpopNonceIssuer(SECRET);
    expect(await issuer.accepts('made-up', START)).toBe(false);
    expect(await issuer.accepts('', START)).toBe(false);
  });

  it('refuses a secret shorter than 32 bytes', () => {
    expect(() => new HmacDpopNonceIssuer('short')).toThrow('at least 32 bytes');
  });
});
