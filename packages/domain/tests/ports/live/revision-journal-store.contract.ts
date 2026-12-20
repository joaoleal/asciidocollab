/**
 * @file Behaviour every `RevisionJournalStore` adapter must show, run against the in-memory fake here and
 * against every adapter in `packages/infrastructure`.
 */
import type { RevisionJournalStore } from '../../../src/ports/live/revision-journal-store';
import type { LiveDocumentKey, RevisionAuthor } from '../../../src/ports/storage/collaborative-document-service';
import { AgentGrantId } from '../../../src/value-objects/ids/agent-grant-id';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { UserId } from '../../../src/value-objects/ids/user-id';
import { YjsStateId } from '../../../src/value-objects/ids/yjs-state-id';

const T0 = new Date('2026-12-20T12:00:00.000Z');
const at = (ms: number): Date => new Date(T0.getTime() + ms);

const PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440010');
const DOCUMENT: LiveDocumentKey = { projectId: PROJECT, yjsStateId: YjsStateId.create('550e8400-e29b-41d4-a716-446655440011') };
const OTHER_DOCUMENT: LiveDocumentKey = { projectId: PROJECT, yjsStateId: YjsStateId.create('550e8400-e29b-41d4-a716-446655440012') };
const ALICE: RevisionAuthor = { kind: 'user', userId: UserId.create('550e8400-e29b-41d4-a716-446655440013'), grantId: null };
const BOB: RevisionAuthor = { kind: 'user', userId: UserId.create('550e8400-e29b-41d4-a716-446655440014'), grantId: null };
const AGENT: RevisionAuthor = {
  kind: 'agent',
  userId: ALICE.userId,
  grantId: AgentGrantId.create('550e8400-e29b-41d4-a716-446655440015'),
};

/**
 * Registers the contract's tests.
 *
 * @param makeStore - Builds a store holding no journal; called before every test.
 */
export function describeRevisionJournalStoreContract(makeStore: () => Promise<RevisionJournalStore>): void {
  describe('RevisionJournalStore contract', () => {
    let store: RevisionJournalStore;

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
      const first = await store.append(DOCUMENT, { author: ALICE, edits: [{ from: 0, to: 0, insert: 'a' }] }, at(100));
      const second = await store.append(DOCUMENT, { author: ALICE, edits: [{ from: 1, to: 1, insert: 'b' }] }, at(600));
      expect(second.equals(first)).toBe(true);
      expect(first.isAfter(base)).toBe(true);
      const since = await store.since(DOCUMENT, base.value, at(700));
      expect(since.kind).toBe('revisions');
      if (since.kind !== 'revisions') return;
      expect(since.revisions).toHaveLength(1);
      expect(since.revisions[0].edits).toEqual([{ from: 0, to: 0, insert: 'ab' }]);
      expect(since.revisions[0].author).toEqual(ALICE);
      expect(since.version.equals(first)).toBe(true);
    });

    it('closes the open revision a second after its first change', async () => {
      await store.current(DOCUMENT, T0);
      const first = await store.append(DOCUMENT, { author: ALICE, edits: [{ from: 0, to: 0, insert: 'a' }] }, at(100));
      const second = await store.append(DOCUMENT, { author: ALICE, edits: [{ from: 1, to: 1, insert: 'b' }] }, at(1100));
      expect(second.isAfter(first)).toBe(true);
    });

    it('closes the open revision on a read, so the version read covers exactly the content read', async () => {
      await store.current(DOCUMENT, T0);
      const first = await store.append(DOCUMENT, { author: ALICE, edits: [{ from: 0, to: 0, insert: 'a' }] }, at(100));
      const read = await store.current(DOCUMENT, at(200));
      expect(read.equals(first)).toBe(true);
      const second = await store.append(DOCUMENT, { author: ALICE, edits: [{ from: 1, to: 1, insert: 'b' }] }, at(300));
      expect(second.isAfter(first)).toBe(true);
    });

    it('starts a new revision for another author', async () => {
      const base = await store.current(DOCUMENT, T0);
      await store.append(DOCUMENT, { author: ALICE, edits: [{ from: 0, to: 0, insert: 'a' }] }, at(100));
      await store.append(DOCUMENT, { author: BOB, edits: [{ from: 1, to: 1, insert: 'b' }] }, at(200));
      const since = await store.since(DOCUMENT, base.value, at(300));
      expect(since.kind === 'revisions' && since.revisions.map((revision) => revision.author)).toEqual([ALICE, BOB]);
    });

    it("keeps an agent's change as a revision of its own, closing the open one", async () => {
      const base = await store.current(DOCUMENT, T0);
      await store.append(DOCUMENT, { author: ALICE, edits: [{ from: 0, to: 0, insert: 'a' }] }, at(100));
      const agent = await store.append(DOCUMENT, { author: AGENT, edits: [{ from: 1, to: 1, insert: 'x' }] }, at(150));
      const after = await store.append(DOCUMENT, { author: ALICE, edits: [{ from: 2, to: 2, insert: 'b' }] }, at(200));
      expect(after.isAfter(agent)).toBe(true);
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
      const first = await store.append(DOCUMENT, { author: AGENT, edits: [{ from: 0, to: 0, insert: 'a' }] }, at(100));
      await store.append(DOCUMENT, { author: AGENT, edits: [{ from: 1, to: 1, insert: 'b' }] }, at(200));
      const since = await store.since(DOCUMENT, first.value, at(300));
      expect(since.kind === 'revisions' && since.revisions.map((revision) => revision.edits)).toEqual([[{ from: 1, to: 1, insert: 'b' }]]);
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
      expect(next.isAfter(base)).toBe(true);
    });

    it('never issues a version again after a journal is dropped and started again', async () => {
      const before = await store.append(DOCUMENT, { author: AGENT, edits: [] }, T0);
      await store.discard(DOCUMENT);
      expect(await store.journaled()).toEqual([]);
      const restarted = await store.current(DOCUMENT, T0);
      expect(restarted.isAfter(before)).toBe(true);
      const old = await store.since(DOCUMENT, before.value, T0);
      expect(old.kind).toBe('too_old');
    });

    it('keeps documents apart', async () => {
      await store.current(DOCUMENT, T0);
      await store.current(OTHER_DOCUMENT, T0);
      const base = await store.current(OTHER_DOCUMENT, T0);
      await store.append(DOCUMENT, { author: AGENT, edits: [{ from: 0, to: 0, insert: 'a' }] }, at(10));
      const since = await store.since(OTHER_DOCUMENT, base.value, at(20));
      expect(since.kind === 'revisions' && since.revisions).toEqual([]);
    });

    it('gives each of many changes landing at once its own increasing version, without gaps in the sequence', async () => {
      const base = await store.current(DOCUMENT, T0);
      const versions = await Promise.all(
        Array.from({ length: 40 }, (_, index) => store.append(DOCUMENT, { author: AGENT, edits: [{ from: index, to: index, insert: 'x' }] }, T0)),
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
