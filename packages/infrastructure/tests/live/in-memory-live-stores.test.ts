import { AgentGrantId, FileNodeId, ProjectId, UserId, YjsStateId } from '@asciidocollab/domain';
import { describeAgentFileActivityStoreContract } from '../../../domain/tests/ports/live/agent-file-activity-store.contract';
import { liveContractFixtures } from '../../../domain/tests/ports/live/live-contract-fixtures';
import { describeRevisionJournalStoreContract } from '../../../domain/tests/ports/live/revision-journal-store.contract';
import { InMemoryAgentFileActivityStore } from '../../src/live/in-memory-agent-file-activity-store';
import { InMemoryRevisionJournalStore } from '../../src/live/in-memory-revision-journal-store';

const fixtures = liveContractFixtures({ ProjectId, YjsStateId, UserId, AgentGrantId, FileNodeId });

describeRevisionJournalStoreContract(fixtures, async () => new InMemoryRevisionJournalStore());
describeAgentFileActivityStoreContract(fixtures, async () => new InMemoryAgentFileActivityStore());

describe('InMemoryRevisionJournalStore revision cap', () => {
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
});
