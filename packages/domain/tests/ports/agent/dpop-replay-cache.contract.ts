/**
 * @file Behaviour every `DpopReplayCache` adapter must show, run against the in-memory fake here and
 * against the Prisma adapter in `packages/infrastructure`.
 */
import type { DpopReplayCache } from '../../../src/ports/agent/dpop-replay-cache';

const EARLY = new Date('2026-12-20T12:00:00.000Z');
const LATE = new Date('2026-12-20T12:01:00.000Z');

/**
 * Registers the contract's tests.
 *
 * @param makeCache - Builds a cache over an empty store; called before every test.
 */
export function describeDpopReplayCacheContract(makeCache: () => Promise<DpopReplayCache>): void {
  describe('DpopReplayCache contract', () => {
    let cache: DpopReplayCache;

    beforeEach(async () => {
      cache = await makeCache();
    });

    it('accepts a proof the first time and refuses it the second', async () => {
      expect(await cache.seenBefore('jti-1', 'key-a', LATE)).toBe(false);
      expect(await cache.seenBefore('jti-1', 'key-a', LATE)).toBe(true);
    });

    it('treats the same id under another key as another proof', async () => {
      expect(await cache.seenBefore('jti-1', 'key-a', LATE)).toBe(false);
      expect(await cache.seenBefore('jti-1', 'key-b', LATE)).toBe(false);
    });

    it('accepts exactly one of many racing copies of a proof', async () => {
      const answers = await Promise.all(Array.from({ length: 20 }, () => cache.seenBefore('jti-race', 'key-a', LATE)));
      expect(answers.filter((seen) => !seen)).toHaveLength(1);
    });

    it('forgets only the records that expired', async () => {
      await cache.seenBefore('jti-old', 'key-a', EARLY);
      await cache.seenBefore('jti-new', 'key-a', LATE);
      expect(await cache.expireBefore(EARLY)).toBe(1);
      expect(await cache.seenBefore('jti-new', 'key-a', LATE)).toBe(true);
      expect(await cache.seenBefore('jti-old', 'key-a', LATE)).toBe(false);
    });
  });
}
