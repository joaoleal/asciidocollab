/**
 * @file Behaviour every `RevisionJournalStore` adapter must show, run against the in-memory fake here and
 * against every adapter in `packages/infrastructure`.
 */
import type { JournaledEdit } from '../../../src/text/journaled-edit';
import type { AuthorOf, DocumentKeyOf, LiveContractFixtures } from './live-contract-fixtures';

const T0 = new Date('2026-12-20T12:00:00.000Z');
const at = (ms: number): Date => new Date(T0.getTime() + ms);

/** A version as the contract reads it. */
interface VersionLike {
  /** The number. */
  readonly value: number;
}

/** A revision as the contract reads it. */
interface RevisionLike<A> {
  /** Position in the journal. */
  readonly seq: number;
  /** Version once it is in. */
  readonly version: VersionLike;
  /** Who made it. */
  readonly author: A;
  /** Its edits. */
  readonly edits: readonly JournaledEdit[];
}

/**
 * Compares two versions.
 *
 * @param a - One version.
 * @param b - The other.
 * @returns True when `a` is later.
 */
function isAfter(a: VersionLike, b: VersionLike): boolean {
  return a.value > b.value;
}

/** The store's shape over the caller's id classes. */
export interface JournalStoreUnderTest<K, A> {
  append(document: K, change: { readonly author: A; readonly edits: readonly JournaledEdit[] }, now: Date): Promise<VersionLike>;
  current(document: K, now: Date): Promise<VersionLike>;
  since(
    document: K,
    version: number,
    now: Date,
  ): Promise<{ readonly kind: 'revisions'; readonly version: VersionLike; readonly revisions: readonly RevisionLike<A>[] } | { readonly kind: 'too_old'; readonly version: VersionLike }>;
  discard(document: K): Promise<void>;
  journaled(): Promise<readonly K[]>;
}

/**
 * Registers the contract's tests.
 *
 * @param fixtures - Keys and authors built from the caller's id classes.
 * @param makeStore - Builds a store holding no journal; called before every test.
 */
export function describeRevisionJournalStoreContract<P, Y, U, G, F>(
  fixtures: LiveContractFixtures<P, Y, U, G, F>,
  makeStore: () => Promise<JournalStoreUnderTest<DocumentKeyOf<P, Y>, AuthorOf<U, G>>>,
): void {
  const { document: DOCUMENT, otherDocument: OTHER_DOCUMENT, alice: ALICE, bob: BOB, agent: AGENT } = fixtures;

  describe('RevisionJournalStore contract', () => {
    let store: JournalStoreUnderTest<DocumentKeyOf<P, Y>, AuthorOf<U, G>>;

    beforeEach(async () => {
      store = await makeStore();
    });

    it('starts an empty journal at the current time', async () => {
      const started = await store.current(DOCUMENT, T0);
      expect(started.value).toBe(T0.getTime());
      expect(await store.journaled()).toEqual([DOCUMENT]);
    });

    it('gathers one person typing within a second into one revision', async () => {
      const base = await store.current(DOCUMENT, T0);
      const first = await store.append(DOCUMENT, { author: ALICE, edits: [{ from: 0, to: 0, insert: 'a', removed: '' }] }, at(100));
      const second = await store.append(DOCUMENT, { author: ALICE, edits: [{ from: 1, to: 1, insert: 'b', removed: '' }] }, at(600));
      expect(second.value).toBe(first.value);
      expect(isAfter(first, base)).toBe(true);
      const since = await store.since(DOCUMENT, base.value, at(700));
      expect(since.kind).toBe('revisions');
      if (since.kind !== 'revisions') return;
      expect(since.revisions).toHaveLength(1);
      expect(since.revisions[0].edits).toEqual([{ from: 0, to: 0, insert: 'ab', removed: '' }]);
      expect(since.revisions[0].author).toEqual(ALICE);
      expect(since.version.value === first.value).toBe(true);
    });

    it('keeps what was removed, so an earlier text can be told from a later one', async () => {
      const base = await store.current(DOCUMENT, T0);
      await store.append(DOCUMENT, { author: ALICE, edits: [{ from: 1, to: 3, insert: 'XY', removed: 'bc' }] }, at(100));
      await store.append(DOCUMENT, { author: ALICE, edits: [{ from: 2, to: 4, insert: '', removed: 'Yd' }] }, at(200));
      await store.append(DOCUMENT, { author: AGENT, edits: [{ from: 0, to: 1, insert: '', removed: 'a' }] }, at(300));
      const since = await store.since(DOCUMENT, base.value, at(400));
      expect(since.kind === 'revisions' && since.revisions.map((revision) => revision.edits)).toEqual([
        [{ from: 1, to: 4, insert: 'X', removed: 'bcd' }],
        [{ from: 0, to: 1, insert: '', removed: 'a' }],
      ]);
    });

    it('closes the open revision a second after its first change', async () => {
      await store.current(DOCUMENT, T0);
      const first = await store.append(DOCUMENT, { author: ALICE, edits: [{ from: 0, to: 0, insert: 'a', removed: '' }] }, at(100));
      const second = await store.append(DOCUMENT, { author: ALICE, edits: [{ from: 1, to: 1, insert: 'b', removed: '' }] }, at(1100));
      expect(isAfter(second, first)).toBe(true);
    });

    it('closes the open revision on a read, so the version read covers exactly the content read', async () => {
      await store.current(DOCUMENT, T0);
      const first = await store.append(DOCUMENT, { author: ALICE, edits: [{ from: 0, to: 0, insert: 'a', removed: '' }] }, at(100));
      const read = await store.current(DOCUMENT, at(200));
      expect(read.value === first.value).toBe(true);
      const second = await store.append(DOCUMENT, { author: ALICE, edits: [{ from: 1, to: 1, insert: 'b', removed: '' }] }, at(300));
      expect(isAfter(second, first)).toBe(true);
    });

    it('starts a new revision for another author', async () => {
      const base = await store.current(DOCUMENT, T0);
      await store.append(DOCUMENT, { author: ALICE, edits: [{ from: 0, to: 0, insert: 'a', removed: '' }] }, at(100));
      await store.append(DOCUMENT, { author: BOB, edits: [{ from: 1, to: 1, insert: 'b', removed: '' }] }, at(200));
      const since = await store.since(DOCUMENT, base.value, at(300));
      expect(since.kind === 'revisions' && since.revisions.map((revision) => revision.author)).toEqual([ALICE, BOB]);
    });

    it("keeps an agent's change as a revision of its own, closing the open one", async () => {
      const base = await store.current(DOCUMENT, T0);
      await store.append(DOCUMENT, { author: ALICE, edits: [{ from: 0, to: 0, insert: 'a', removed: '' }] }, at(100));
      const agent = await store.append(DOCUMENT, { author: AGENT, edits: [{ from: 1, to: 1, insert: 'x', removed: '' }] }, at(150));
      const after = await store.append(DOCUMENT, { author: ALICE, edits: [{ from: 2, to: 2, insert: 'b', removed: '' }] }, at(200));
      expect(isAfter(after, agent)).toBe(true);
      const since = await store.since(DOCUMENT, base.value, at(300));
      if (since.kind !== 'revisions') throw new Error('expected revisions');
      expect(since.revisions.map((revision) => [revision.seq, revision.author.kind])).toEqual([
        [1, 'user'],
        [2, 'agent'],
        [3, 'user'],
      ]);
    });

    it('lists only the revisions after the version given', async () => {
      await store.current(DOCUMENT, T0);
      const first = await store.append(DOCUMENT, { author: AGENT, edits: [{ from: 0, to: 0, insert: 'a', removed: '' }] }, at(100));
      await store.append(DOCUMENT, { author: AGENT, edits: [{ from: 1, to: 1, insert: 'b', removed: '' }] }, at(200));
      const since = await store.since(DOCUMENT, first.value, at(300));
      expect(since.kind === 'revisions' && since.revisions.map((revision) => revision.edits)).toEqual([[{ from: 1, to: 1, insert: 'b', removed: '' }]]);
    });

    it('answers too old for a version before the journal or one never issued', async () => {
      const base = await store.current(DOCUMENT, T0);
      const before = await store.since(DOCUMENT, base.value - 1, at(10));
      const never = await store.since(DOCUMENT, base.value + 10_000_000, at(10));
      const covered = await store.since(DOCUMENT, base.value, at(10));
      expect([before.kind, never.kind, covered.kind]).toEqual(['too_old', 'too_old', 'revisions']);
    });

    it('keeps versions increasing when the clock goes back', async () => {
      const base = await store.current(DOCUMENT, at(5000));
      const next = await store.append(DOCUMENT, { author: AGENT, edits: [] }, T0);
      expect(isAfter(next, base)).toBe(true);
    });

    it('never issues a version again after a journal is dropped and started again', async () => {
      const before = await store.append(DOCUMENT, { author: AGENT, edits: [] }, T0);
      await store.discard(DOCUMENT);
      expect(await store.journaled()).toEqual([]);
      const restarted = await store.current(DOCUMENT, T0);
      expect(isAfter(restarted, before)).toBe(true);
      const old = await store.since(DOCUMENT, before.value, T0);
      expect(old.kind).toBe('too_old');
    });

    it('keeps documents apart', async () => {
      await store.current(DOCUMENT, T0);
      await store.current(OTHER_DOCUMENT, T0);
      const base = await store.current(OTHER_DOCUMENT, T0);
      await store.append(DOCUMENT, { author: AGENT, edits: [{ from: 0, to: 0, insert: 'a', removed: '' }] }, at(10));
      const since = await store.since(OTHER_DOCUMENT, base.value, at(20));
      expect(since.kind === 'revisions' && since.revisions).toEqual([]);
    });

    it('gives each of many changes landing at once its own increasing version, without gaps in the sequence', async () => {
      const base = await store.current(DOCUMENT, T0);
      const versions = await Promise.all(
        Array.from({ length: 40 }, (_, index) => store.append(DOCUMENT, { author: AGENT, edits: [{ from: index, to: index, insert: 'x', removed: '' }] }, T0)),
      );
      expect(new Set(versions.map((version) => version.value)).size).toBe(40);
      const since = await store.since(DOCUMENT, base.value, T0);
      if (since.kind !== 'revisions') throw new Error('expected revisions');
      expect(since.revisions.map((revision) => revision.seq)).toEqual(Array.from({ length: 40 }, (_, index) => index + 1));
      const ordered = since.revisions.map((revision) => revision.version.value);
      expect(ordered).toEqual(ordered.toSorted((a, b) => a - b));
    });
  });
}
