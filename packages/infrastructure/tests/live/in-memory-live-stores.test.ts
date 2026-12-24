import { AgentGrantId, FileNodeId, ProjectId, RegionClaim, UserId, YjsStateId } from '@asciidocollab/domain';
import type { LiveDocumentKey } from '@asciidocollab/domain';
import { describeAgentFileActivityStoreContract } from '../../../domain/tests/ports/live/agent-file-activity-store.contract';
import { liveContractFixtures } from '../../../domain/tests/ports/live/live-contract-fixtures';
import { describeRegionClaimStoreContract } from '../../../domain/tests/ports/live/region-claim-store.contract';
import { describeRevisionJournalStoreContract } from '../../../domain/tests/ports/live/revision-journal-store.contract';
import { InMemoryAgentFileActivityStore } from '../../src/live/in-memory-agent-file-activity-store';
import { InMemoryRegionClaimStore } from '../../src/live/in-memory-region-claim-store';
import { InMemoryRevisionJournalStore } from '../../src/live/in-memory-revision-journal-store';

const fixtures = liveContractFixtures({ ProjectId, YjsStateId, UserId, AgentGrantId, FileNodeId });

describeRevisionJournalStoreContract(fixtures, async () => new InMemoryRevisionJournalStore());
describeAgentFileActivityStoreContract(fixtures, async () => new InMemoryAgentFileActivityStore());
describeRegionClaimStoreContract(fixtures, (properties) => RegionClaim.create(properties), async () => new InMemoryRegionClaimStore());

/**
 * Reads whether a journal still reaches back to a version.
 *
 * @param store - The journal.
 * @param document - The live document.
 * @param version - The version a caller has.
 * @param now - The time of the read.
 * @returns `revisions` when it does, `too_old` otherwise.
 */
async function kindSince(store: InMemoryRevisionJournalStore, document: LiveDocumentKey, version: number, now: Date): Promise<string> {
  const since = await store.since(document, version, now);
  return since.kind;
}

describe('InMemoryRevisionJournalStore limits', () => {
  const document = {
    projectId: ProjectId.create('550e8400-e29b-41d4-a716-446655440040'),
    yjsStateId: YjsStateId.create('550e8400-e29b-41d4-a716-446655440041'),
  };
  const agent = {
    kind: 'agent' as const,
    userId: UserId.create('550e8400-e29b-41d4-a716-446655440042'),
    grantId: AgentGrantId.create('550e8400-e29b-41d4-a716-446655440043'),
  };
  const now = new Date('2026-12-20T12:00:00.000Z');

  it('drops the oldest revisions past the cap, making the versions before them too old', async () => {
    const store = new InMemoryRevisionJournalStore(2);
    const base = await store.current(document, now);
    const first = await store.append(document, { author: agent, edits: [] }, now);
    const second = await store.append(document, { author: agent, edits: [] }, now);
    await store.append(document, { author: agent, edits: [] }, now);
    const fromBase = await store.since(document, base.value, now);
    expect(fromBase.kind).toBe('too_old');
    const fromFirst = await store.since(document, first.value, now);
    expect(fromFirst.kind === 'revisions' && fromFirst.revisions.map((revision) => revision.seq)).toEqual([2, 3]);
    const fromSecond = await store.since(document, second.value, now);
    expect(fromSecond.kind).toBe('revisions');
  });

  it('drops the oldest revisions once their text outgrows the byte budget', async () => {
    const store = new InMemoryRevisionJournalStore(100, 1100);
    const base = await store.current(document, now);
    const insert = (text: string) => store.append(document, { author: agent, edits: [{ from: 0, to: 0, insert: text, removed: '' }] }, now);
    const first = await insert('a'.repeat(400));
    expect(await kindSince(store, document, base.value, now)).toBe('revisions');
    await insert('b'.repeat(400));
    const last = await insert('c'.repeat(400));
    expect(await kindSince(store, document, base.value, now)).toBe('too_old');
    const kept = await store.since(document, first.value, now);
    expect(kept.kind === 'revisions' && kept.revisions.map((revision) => revision.seq)).toEqual([2, 3]);
    const current = await store.current(document, now);
    expect(current.value).toBe(last.value);
  });

  it('counts bytes rather than characters, and the cost of revisions that hold no text', async () => {
    const wide = new InMemoryRevisionJournalStore(100, 1000);
    const start = await wide.current(document, now);
    await wide.append(document, { author: agent, edits: [{ from: 0, to: 0, insert: '\u6F22'.repeat(400), removed: '' }] }, now);
    expect(await kindSince(wide, document, start.value, now)).toBe('too_old');

    const cut = new InMemoryRevisionJournalStore(100, 1000);
    const whole = await cut.current(document, now);
    await cut.append(document, { author: agent, edits: [{ from: 0, to: 900, insert: '', removed: 'x'.repeat(900) }] }, now);
    expect(await kindSince(cut, document, whole.value, now)).toBe('too_old');

    const empty = new InMemoryRevisionJournalStore(100, 1000);
    const begin = await empty.current(document, now);
    for (let index = 0; index < 50; index += 1) await empty.append(document, { author: agent, edits: [{ from: 0, to: 1, insert: '', removed: '.' }] }, now);
    expect(await kindSince(empty, document, begin.value, now)).toBe('too_old');
  });

  it('keeps no revision larger than the whole budget, yet still knows the current version', async () => {
    const store = new InMemoryRevisionJournalStore(100, 1000);
    const base = await store.current(document, now);
    const huge = await store.append(document, { author: agent, edits: [{ from: 0, to: 0, insert: 'x'.repeat(5000), removed: '' }] }, now);
    expect(await kindSince(store, document, base.value, now)).toBe('too_old');
    expect(await store.since(document, huge.value, now)).toMatchObject({ kind: 'revisions', revisions: [] });
  });

  it('gives each document a budget of its own', async () => {
    const store = new InMemoryRevisionJournalStore(100, 1000);
    const other = { ...document, yjsStateId: YjsStateId.create('550e8400-e29b-41d4-a716-446655440044') };
    const base = await store.current(document, now);
    await store.append(document, { author: agent, edits: [{ from: 0, to: 0, insert: 'a'.repeat(600), removed: '' }] }, now);
    await store.append(other, { author: agent, edits: [{ from: 0, to: 0, insert: 'b'.repeat(600), removed: '' }] }, now);
    expect(await kindSince(store, document, base.value, now)).toBe('revisions');
  });
});
