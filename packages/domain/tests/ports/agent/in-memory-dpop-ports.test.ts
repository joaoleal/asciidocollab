import { describeDpopReplayCacheContract } from './dpop-replay-cache.contract';
import { InMemoryDpopNonceIssuer } from './in-memory-dpop-nonce-issuer';
import { InMemoryDpopReplayCache } from './in-memory-dpop-replay-cache';

describeDpopReplayCacheContract(async () => new InMemoryDpopReplayCache());

describe('InMemoryDpopNonceIssuer', () => {
  it('accepts the nonce of the current and of the previous five-minute slot only', async () => {
    const issuer = new InMemoryDpopNonceIssuer();
    const issuedAt = new Date('2026-12-20T12:00:00.000Z');
    const nonce = await issuer.issue(issuedAt);
    expect(await issuer.accepts(nonce, new Date('2026-12-20T12:09:59.000Z'))).toBe(true);
    expect(await issuer.accepts(nonce, new Date('2026-12-20T12:10:00.000Z'))).toBe(false);
    expect(await issuer.accepts('nonce-0', issuedAt)).toBe(false);
  });
});
