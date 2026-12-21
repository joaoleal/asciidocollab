import { RecordRevisionUseCase } from '../../../src/use-cases/live/record-revision';
import { ALICE, DOCUMENT, GRANT, liveWorld } from './live-world';

describe('RecordRevisionUseCase', () => {
  it('journals a change with its author at the current time and returns the version covering it', async () => {
    const world = liveWorld();
    const base = await world.journal.current(DOCUMENT, world.clock.now());
    world.clock.advance(5);
    const recordRevision = new RecordRevisionUseCase(world.journal, world.clock);
    const version = await recordRevision.execute({ document: DOCUMENT, author: ALICE, edits: [{ from: 0, to: 0, insert: 'hi', removed: '' }] });
    expect(version?.isAfter(base)).toBe(true);
    const since = await world.journal.since(DOCUMENT, base.value, world.clock.now());
    expect(since.kind === 'revisions' && since.revisions.map((revision) => [revision.author, revision.edits])).toEqual([
      [ALICE, [{ from: 0, to: 0, insert: 'hi', removed: '' }]],
    ]);
  });

  it("journals an agent's change as its own revision", async () => {
    const world = liveWorld();
    const recordRevision = new RecordRevisionUseCase(world.journal, world.clock);
    await recordRevision.execute({ document: DOCUMENT, author: ALICE, edits: [{ from: 0, to: 0, insert: 'a', removed: '' }] });
    const agentVersion = await recordRevision.execute({
      document: DOCUMENT,
      author: { kind: 'agent', userId: ALICE.userId, grantId: GRANT },
      edits: [{ from: 1, to: 1, insert: 'b', removed: '' }],
    });
    const after = await recordRevision.execute({ document: DOCUMENT, author: ALICE, edits: [{ from: 2, to: 2, insert: 'c', removed: '' }] });
    expect(agentVersion !== null && after?.isAfter(agentVersion)).toBe(true);
  });

  it('drops the journal for a change nobody can be named for, so older versions are too old', async () => {
    const world = liveWorld();
    const recordRevision = new RecordRevisionUseCase(world.journal, world.clock);
    const before = await recordRevision.execute({ document: DOCUMENT, author: ALICE, edits: [] });
    expect(await recordRevision.execute({ document: DOCUMENT, author: null, edits: [{ from: 0, to: 0, insert: 'x', removed: '' }] })).toBeNull();
    const since = await world.journal.since(DOCUMENT, before?.value ?? 0, world.clock.now());
    expect(since.kind).toBe('too_old');
  });
});
