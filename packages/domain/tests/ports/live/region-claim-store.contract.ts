/**
 * @file Behaviour every `RegionClaimStore` adapter must show, run against the in-memory fake here and
 * against every adapter in `packages/infrastructure`.
 */
import type { DocumentKeyOf, LiveContractFixtures } from './live-contract-fixtures';

const T0 = new Date('2026-12-21T10:00:00.000Z');
const MINUTE = 60_000;
const at = (ms: number): Date => new Date(T0.getTime() + ms);

/** A claim's shape over the caller's id classes. */
export interface ClaimOf<C> {
  readonly id: string;
  readonly range: { readonly from: number; readonly to: number };
  renewed(at: Date): C;
  movedTo(range: { readonly from: number; readonly to: number }): C;
}

/** The store's shape over the caller's id classes. */
export interface ClaimStoreUnderTest<P, Y, C> {
  tryClaim(document: DocumentKeyOf<P, Y>, claim: C, now: Date): Promise<{ readonly kind: 'taken' } | { readonly kind: 'refused'; readonly by: C }>;
  refresh(document: DocumentKeyOf<P, Y>, claim: C, now: Date): Promise<boolean>;
  release(sessionId: string, claims?: { readonly only: readonly string[] } | { readonly except: readonly string[] }): Promise<void>;
  liveFor(document: DocumentKeyOf<P, Y>, now: Date): Promise<readonly C[]>;
}

/** What a caller's copy of the claim class is built from. */
export interface ClaimPropertiesOf<G> {
  readonly id: string;
  readonly sessionId: string;
  readonly grantId: G;
  readonly holder: { readonly agentName: string; readonly onBehalfOf: string };
  readonly anchor: Uint8Array;
  readonly range: { readonly from: number; readonly to: number };
  readonly lastRequestAt: Date;
}

/**
 * Registers the contract's tests.
 *
 * @param fixtures - Ids built from the caller's id classes.
 * @param createClaim - Builds a claim with the caller's copy of the class.
 * @param makeStore - Builds an empty store; called before every test.
 */
export function describeRegionClaimStoreContract<P, Y, U, G, F, C extends ClaimOf<C>>(
  fixtures: LiveContractFixtures<P, Y, U, G, F>,
  createClaim: (properties: ClaimPropertiesOf<G>) => C,
  makeStore: () => Promise<ClaimStoreUnderTest<P, Y, C>>,
): void {
  const { document, otherDocument, grant, otherGrant } = fixtures;
  const claim = (id: string, from: number, to: number, overrides: Partial<ClaimPropertiesOf<G>> = {}): C =>
    createClaim({
      id,
      sessionId: 'session-1',
      grantId: grant,
      holder: { agentName: 'Claude', onBehalfOf: 'Alice' },
      anchor: new Uint8Array([1]),
      range: { from, to },
      lastRequestAt: T0,
      ...overrides,
    });
  const others = (id: string, from: number, to: number, overrides: Partial<ClaimPropertiesOf<G>> = {}): C =>
    claim(id, from, to, { sessionId: 'session-2', grantId: otherGrant, ...overrides });
  const ids = (claims: readonly C[]): string[] => claims.map((held) => held.id);

  describe('RegionClaimStore contract', () => {
    let store: ClaimStoreUnderTest<P, Y, C>;

    beforeEach(async () => {
      store = await makeStore();
    });

    it('refuses another grant an overlapping region, naming the claim in the way', async () => {
      expect(await store.tryClaim(document, claim('a', 10, 20), T0)).toEqual({ kind: 'taken' });
      const refused = await store.tryClaim(document, others('b', 15, 30), T0);
      expect(refused.kind === 'refused' && refused.by.id).toBe('a');
      expect(ids(await store.liveFor(document, T0))).toEqual(['a']);
    });

    it('lets another grant claim beside it, and in other documents', async () => {
      await store.tryClaim(document, claim('a', 10, 20), T0);
      expect(await store.tryClaim(document, others('b', 20, 30), T0)).toEqual({ kind: 'taken' });
      expect(await store.tryClaim(otherDocument, others('c', 10, 20), T0)).toEqual({ kind: 'taken' });
      expect(ids(await store.liveFor(document, T0))).toEqual(['a', 'b']);
      expect(ids(await store.liveFor(otherDocument, T0))).toEqual(['c']);
    });

    it('lets one grant claim overlapping regions', async () => {
      await store.tryClaim(document, claim('a', 10, 20), T0);
      expect(await store.tryClaim(document, claim('b', 15, 30), T0)).toEqual({ kind: 'taken' });
    });

    it('gives a region to exactly one of many grants asking at once', async () => {
      const attempts = await Promise.all(
        Array.from({ length: 20 }, (_, index) =>
          store.tryClaim(document, index % 2 === 0 ? claim(`a${index}`, 10, 20) : others(`b${index}`, 12, 18), T0),
        ),
      );
      const holders = new Set(ids(await store.liveFor(document, T0)).map((id) => id[0]));
      expect(holders.size).toBe(1);
      expect(attempts.filter(({ kind }) => kind === 'taken')).toHaveLength(10);
    });

    it('frees a region five minutes after its holder\'s last request', async () => {
      await store.tryClaim(document, claim('a', 10, 20), T0);
      const early = await store.tryClaim(document, others('b', 10, 20, { lastRequestAt: at(5 * MINUTE - 1) }), at(5 * MINUTE - 1));
      expect(early.kind).toBe('refused');
      expect(await store.liveFor(document, at(5 * MINUTE))).toEqual([]);
      expect(await store.tryClaim(document, others('b', 10, 20, { lastRequestAt: at(5 * MINUTE) }), at(5 * MINUTE))).toEqual({ kind: 'taken' });
    });

    it('keeps a renewed claim longer', async () => {
      const held = claim('a', 10, 20);
      await store.tryClaim(document, held, T0);
      expect(await store.refresh(document, held.renewed(at(4 * MINUTE)), at(4 * MINUTE))).toBe(true);
      expect(ids(await store.liveFor(document, at(8 * MINUTE)))).toEqual(['a']);
      expect(ids(await store.liveFor(document, at(9 * MINUTE)))).toEqual([]);
    });

    it('compares with where a claim was last recorded to be', async () => {
      const held = claim('a', 10, 20);
      await store.tryClaim(document, held, T0);
      await store.refresh(document, held.movedTo({ from: 110, to: 120 }), T0);
      const before = await store.tryClaim(document, others('b', 10, 20), T0);
      const now = await store.tryClaim(document, others('c', 110, 120), T0);
      expect([before.kind, now.kind]).toEqual(['taken', 'refused']);
    });

    it('never brings back a claim that lapsed or was released', async () => {
      const held = claim('a', 10, 20);
      await store.tryClaim(document, held, T0);
      expect(await store.refresh(document, held.renewed(at(5 * MINUTE)), at(5 * MINUTE))).toBe(false);
      const again = claim('b', 10, 20);
      await store.tryClaim(document, again, T0);
      await store.release('session-1');
      expect(await store.refresh(document, again.renewed(at(MINUTE)), at(MINUTE))).toBe(false);
      expect(await store.liveFor(document, at(MINUTE))).toEqual([]);
    });

    it('releases every claim of one session and no other', async () => {
      await store.tryClaim(document, claim('a', 10, 20), T0);
      await store.tryClaim(otherDocument, claim('b', 10, 20), T0);
      await store.tryClaim(document, others('c', 30, 40), T0);
      await store.release('session-1');
      expect(ids(await store.liveFor(document, T0))).toEqual(['c']);
      expect(await store.liveFor(otherDocument, T0)).toEqual([]);
    });

    it('releases only the claims of a session that are named, or all but those', async () => {
      for (const name of ['a', 'b', 'c']) await store.tryClaim(document, claim(name, 10, 20), T0);
      await store.release('session-1', { only: ['b', 'unknown'] });
      expect(ids(await store.liveFor(document, T0))).toEqual(['a', 'c']);
      await store.tryClaim(document, others('d', 30, 40), T0);
      await store.release('session-1', { except: ['c'] });
      expect(ids(await store.liveFor(document, T0))).toEqual(['c', 'd']);
    });
  });
}
