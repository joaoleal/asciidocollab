import {
  AgentGrantId,
  ApplyAnchoredEditsUseCase,
  CollaborativeDocumentUnavailableError,
  DeadlineExceededError,
  FileNodeId,
  RecordRevisionUseCase,
  RegionClaim,
  YjsStateId,
} from '../../../src';
import type { AgentPresenceEntry, AnchoredEdit, ApplyAnchoredEditsRequest, ApplyAnchoredEditsResult, FollowingRange } from '../../../src';
import type { InMemoryAgentPresencePublisher } from '../../ports/live/in-memory-agent-presence-publisher';
import { InMemoryRegionClaimStore } from '../../ports/live/in-memory-region-claim-store';
import { ALICE, DOCUMENT, GRANT, liveWorld } from './live-world';

const OTHER_GRANT = AgentGrantId.create('550e8400-e29b-41d4-a716-446655440059');
const ATTRIBUTION = { userId: ALICE.userId, grantId: GRANT, agentName: 'Claude' };

/** A change of lines `from` to `to`. */
const lines = (from: number, to: number, expected: string, replacement: string): AnchoredEdit => ({
  anchor: { kind: 'lines', from, to },
  expected,
  replacement,
});
const occurrence = (text: string, n: number, replacement: string): AnchoredEdit => ({
  anchor: { kind: 'occurrence', text, n },
  expected: text,
  replacement,
});

/** A document an agent has read, with the live side that applies its edits. */
async function opened(text: string) {
  const world = { ...liveWorld(), claims: new InMemoryRegionClaimStore() };
  world.gateway.seed(DOCUMENT, text);
  const version = await world.journal.current(DOCUMENT, world.clock.now());
  const record = new RecordRevisionUseCase(world.journal, world.clock);
  const type = async (from: number, to: number, insert: string): Promise<void> => {
    const removed = world.gateway.textOf(DOCUMENT).slice(from, to);
    world.gateway.type(DOCUMENT, { from, to }, insert);
    await record.execute({ document: DOCUMENT, author: ALICE, edits: [{ from, to, insert, removed }] });
  };
  const claim = async (passage: string, grantId = OTHER_GRANT): Promise<void> => {
    const from = world.gateway.textOf(DOCUMENT).indexOf(passage);
    const range = { from, to: from + passage.length };
    const anchor = await world.gateway.transact(DOCUMENT, null, (live) => live.anchorFor(range));
    const holder = { agentName: 'Codex', onBehalfOf: 'Bob' };
    await world.claims.tryClaim(
      DOCUMENT,
      RegionClaim.create({ id: passage, sessionId: 's', grantId, holder, anchor, range, lastRequestAt: world.clock.now() }),
      world.clock.now(),
    );
  };
  const useCase = new ApplyAnchoredEditsUseCase(world);
  const apply = async (
    edits: readonly AnchoredEdit[],
    overrides: Partial<ApplyAnchoredEditsRequest> = {},
  ): Promise<ApplyAnchoredEditsResult> => {
    const result = await useCase.execute({
      document: DOCUMENT,
      baseVersion: version.value,
      mode: 'atomic',
      deletionThreshold: null,
      hold: false,
      approved: false,
      attribution: ATTRIBUTION,
      edits,
      deadline: new Date(world.clock.now().getTime() + 10_000),
      ...overrides,
    });
    if (!result.success) throw result.error;
    return result.value;
  };
  const textAt = (range: FollowingRange): Promise<string | null> =>
    world.gateway.transact(DOCUMENT, null, (live) => {
      const place = live.resolve(range);
      return place === null ? null : live.text().slice(place.from, place.to);
    });
  return { world, version: version.value, type, claim, apply, textAt, text: () => world.gateway.textOf(DOCUMENT) };
}

/** The statuses of an evaluated batch, by position. */
function statuses(result: ApplyAnchoredEditsResult): string[] {
  return result.kind === 'evaluated' ? result.outcomes.map(({ index, status }) => `${index} ${status}`) : [result.kind];
}

/** Where each session's agent is shown. */
async function cursorsOf({ publisher }: { publisher: InMemoryAgentPresencePublisher }) {
  const entries = await publisher.entries();
  return new Map(entries.map(({ sessionId, cursor }) => [sessionId, cursor]));
}

describe('ApplyAnchoredEditsUseCase', () => {
  it('applies the whole batch as one change of the agent, whatever order it is in', async () => {
    const { world, apply, text } = await opened('one\ntwo\nthree\n');
    const result = await apply([lines(3, 3, 'three', '3'), lines(1, 1, 'one', 'uno'), occurrence('two', 1, 'dos dos')]);
    expect(text()).toBe('uno\ndos dos\n3\n');
    expect(statuses(result)).toEqual(['0 applied', '1 applied', '2 applied']);
    expect(world.gateway.changes).toEqual([expect.objectContaining({ attribution: ATTRIBUTION, replaces: 3 })]);
  });

  it('finds lines, sections and occurrences in the text the agent read, and follows them to where they are now', async () => {
    const { type, apply, text } = await opened('= Doc\n\n== First\n\na a\n\n== Second\n\nb\n');
    await type(0, 0, '// a\n// a\n');
    const result = await apply([
      occurrence('a', 2, 'A'),
      { anchor: { kind: 'section', id: '_second' }, expected: '== Second\n\nb\n', replacement: '== Second\n\nB\n' },
      lines(3, 3, '== First', '== 1st'),
    ]);
    expect(statuses(result)).toEqual(['0 applied', '1 applied', '2 applied']);
    expect(text()).toBe('// a\n// a\n= Doc\n\n== 1st\n\na A\n\n== Second\n\nB\n');
  });

  it('applies nothing of a batch when one change no longer matches, and says what is there now', async () => {
    const { world, type, apply, text } = await opened('one\ntwo\nthree\n');
    await type(4, 7, 'TWO!');
    const result = await apply([lines(1, 1, 'one', 'uno'), lines(2, 2, 'two', 'dos'), lines(9, 9, 'nine', '9'), lines(3, 3, 'tree', '3')]);
    expect(result).toMatchObject({
      kind: 'evaluated',
      outcomes: [
        { index: 1, status: 'changed', current: 'TWO!' },
        { index: 2, status: 'changed', current: null },
        { index: 3, status: 'changed', current: 'three' },
      ],
      removedChars: 0,
    });
    expect(text()).toBe('one\nTWO!\nthree\n');
    expect(world.gateway.changes).toEqual([]);
  });

  it('applies the changes that still match when asked for those only', async () => {
    const { type, apply, text } = await opened('one\ntwo\nthree\n');
    await type(4, 7, 'TWO!');
    const result = await apply([lines(1, 1, 'one', 'uno'), lines(2, 2, 'two', 'dos')], { mode: 'partial' });
    expect(statuses(result)).toEqual(['0 applied', '1 changed']);
    expect(text()).toBe('uno\nTWO!\nthree\n');
  });

  it('refuses an edit inside a region another agent claimed, wherever that region is by now', async () => {
    const { world, type, claim, apply, text } = await opened('one\ntwo\nthree\n');
    await claim('two');
    await type(0, 0, '>> ');
    const result = await apply([lines(2, 2, 'two', 'dos'), lines(3, 3, 'three', '3')]);
    expect(result).toMatchObject({
      outcomes: [{ index: 0, status: 'claimed', heldBy: { agentName: 'Codex', onBehalfOf: 'Bob', until: new Date(world.clock.now().getTime() + 300_000) } }],
    });
    expect(text()).toBe('>> one\ntwo\nthree\n');
  });

  it('never holds up a person', async () => {
    const { claim, apply } = await opened('one\ntwo\n');
    await claim('two');
    const person = { userId: ALICE.userId, grantId: null, agentName: null };
    expect(statuses(await apply([lines(2, 2, 'two', 'dos')], { attribution: person }))).toEqual(['0 applied']);
  });

  it('lets a change a person approved into a region another agent claimed', async () => {
    const { claim, apply, text } = await opened('one\ntwo\n');
    await claim('two');
    expect(statuses(await apply([lines(2, 2, 'two', 'dos')], { approved: true }))).toEqual(['0 applied']);
    expect(text()).toBe('one\ndos\n');
  });

  it('lets an agent edit its own claim, and lets a claim lapse', async () => {
    const own = await opened('one\ntwo\n');
    await own.claim('two', GRANT);
    expect(statuses(await own.apply([lines(2, 2, 'two', 'dos')]))).toEqual(['0 applied']);

    const lapsed = await opened('one\ntwo\n');
    await lapsed.claim('two');
    lapsed.world.clock.advance(5 * 60_000);
    expect(statuses(await lapsed.apply([lines(2, 2, 'two', 'dos')]))).toEqual(['0 applied']);
  });

  it('applies nothing when the batch would remove more than allowed, and says how much', async () => {
    const { world, apply, text } = await opened(`${'x'.repeat(50)}\n${'y'.repeat(48)}\n`);
    const cut = [lines(1, 1, 'x'.repeat(50), 'x'.repeat(29))];
    expect(await apply(cut, { deletionThreshold: { percent: 20, chars: 2000 } })).toEqual({
      kind: 'held',
      overThreshold: true,
      held: [{ index: 0, anchor: expect.anything(), line: 1 }],
      refused: [],
      removedChars: 21,
      documentChars: 100,
    });
    expect(await apply(cut, { deletionThreshold: { percent: 100, chars: 20 } })).toMatchObject({ kind: 'held' });
    expect(world.gateway.changes).toEqual([]);
    expect(text()).toHaveLength(100);
    expect(await apply(cut, { deletionThreshold: { percent: 21, chars: 21 } })).toMatchObject({ kind: 'evaluated', removedChars: 21, documentChars: 100 });
  });

  it('counts text that is replaced by as much other text as removed', async () => {
    const { apply } = await opened('some words of a person\n');
    const result = await apply([lines(1, 1, 'some words of a person', 'NOTHING LIKE IT AT ALL')], { deletionThreshold: { percent: 50, chars: 2000 } });
    expect(result).toMatchObject({ kind: 'held', removedChars: 22 });
  });

  it('holds a batch a person must approve, and applies it later wherever its text is by then', async () => {
    const { world, type, apply, text } = await opened('one\ntwo\nthree\n');
    const edits = [lines(2, 2, 'two', 'dos'), lines(3, 3, 'three', '3')];
    const answer = await apply(edits, { hold: true });
    if (answer.kind !== 'held') throw new Error(answer.kind);
    expect(answer).toMatchObject({ overThreshold: false, refused: [], held: [{ index: 0, line: 2 }, { index: 1, line: 3 }] });
    expect(text()).toBe('one\ntwo\nthree\n');

    await type(0, 0, 'zero\n');
    await world.journal.discard(DOCUMENT);
    const later = answer.held.map(({ index, anchor }) => ({ ...edits[index], anchor: { kind: 'followed' as const, anchor } }));
    expect(statuses(await apply(later, { baseVersion: null }))).toEqual(['0 applied', '1 applied']);
    expect(text()).toBe('zero\none\ndos\n3\n');
    expect(await apply(later, { baseVersion: null })).toMatchObject({ kind: 'evaluated', outcomes: [{ status: 'changed' }, { status: 'changed' }] });
  });

  it('holds only what fits, and nothing at all when a change of a whole batch does not', async () => {
    const { apply } = await opened('one\ntwo\n');
    const edits = [lines(1, 1, 'eins', '1'), lines(2, 2, 'two', '2')];
    expect(await apply(edits, { hold: true, mode: 'partial' })).toMatchObject({ kind: 'held', held: [{ index: 1 }], refused: [{ index: 0, status: 'changed' }] });
    expect(statuses(await apply(edits, { hold: true }))).toEqual(['0 changed']);
  });

  it('finds a named place only in a version', async () => {
    const { apply } = await opened('one\n');
    expect(statuses(await apply([lines(1, 1, 'one', 'uno')], { baseVersion: null }))).toEqual(['0 changed']);
  });

  it('reports conflicts rather than the size of a batch that applies nothing anyway', async () => {
    const { apply } = await opened('one\ntwo\n');
    const result = await apply([lines(1, 1, 'one', ''), lines(2, 2, 'zwei', '')], { deletionThreshold: { percent: 1, chars: 1 } });
    expect(statuses(result)).toEqual(['1 changed']);
  });

  it('refuses a version older than the journal, naming the current one', async () => {
    const { version, apply, text } = await opened('one\n');
    expect(await apply([lines(1, 1, 'one', 'uno')], { baseVersion: version - 1 })).toEqual({ kind: 'too_old', version });
    expect(text()).toBe('one\n');
  });

  it('drops the batch once its deadline passed, also while the document was loading', async () => {
    const { world, apply, text } = await opened('one\n');
    const deadline = world.clock.now();
    world.clock.advance(1);
    const looked = jest.fn();
    world.gateway.beforeTransact = looked;
    await expect(apply([lines(1, 1, 'one', 'uno')], { deadline })).rejects.toThrow(DeadlineExceededError);
    expect(looked).not.toHaveBeenCalled();
    world.gateway.beforeTransact = () => world.clock.advance(6000);
    await expect(apply([lines(1, 1, 'one', 'uno')])).rejects.toThrow(DeadlineExceededError);
    expect(text()).toBe('one\n');
  });

  it('keeps what a person types between finding the places and applying the batch', async () => {
    const { world, type, apply, text } = await opened('one\ntwo\nthree\n');
    let transactions = 0;
    world.gateway.beforeTransact = () => {
      transactions += 1;
      if (transactions === 2) void type(0, 0, 'typed ');
    };
    expect(statuses(await apply([lines(2, 2, 'two', 'dos')]))).toEqual(['0 applied']);
    expect(text()).toBe('typed one\ndos\nthree\n');

    const same = await opened('one\ntwo\nthree\n');
    let seen = 0;
    same.world.gateway.beforeTransact = () => {
      seen += 1;
      if (seen === 2) void same.type(5, 5, 'typed');
    };
    expect(statuses(await same.apply([lines(1, 1, 'one', 'uno'), lines(2, 2, 'two', 'dos')]))).toEqual(['1 changed']);
    expect(same.text()).toBe('one\nttypedwo\nthree\n');
  });

  it('looks for the places again when a person typed while it was looking', async () => {
    const { world, type, apply, text } = await opened('one\ntwo\n');
    const since = world.journal.since.bind(world.journal);
    let looks = 0;
    world.journal.since = async (...asked) => {
      looks += 1;
      const answer = await since(...asked);
      if (looks < 5) await type(0, 0, 'x');
      return answer;
    };
    expect(statuses(await apply([lines(2, 2, 'two', 'dos')]))).toEqual(['0 applied']);
    expect(looks).toBe(5);
    expect(text()).toBe('xxxxone\ndos\n');
  });

  it('gives up when typing never pauses long enough to find the places', async () => {
    const { world, type, apply } = await opened('one\n');
    world.gateway.beforeTransact = () => void type(0, 0, 'x');
    await expect(apply([lines(1, 1, 'one', 'uno')])).rejects.toThrow(CollaborativeDocumentUnavailableError);
  });

  it('refuses changes of one batch that reach into the same text', async () => {
    const { apply, text } = await opened('one\ntwo\nthree\n');
    expect(await apply([lines(3, 3, 'three', '3'), lines(1, 2, 'one\ntwo', '1'), lines(2, 2, 'two', 'dos')])).toEqual({
      kind: 'overlapping',
      indexes: [1, 2],
    });
    expect(text()).toBe('one\ntwo\nthree\n');
  });

  it('refuses two changes that go to the same empty place, and takes two that only touch', async () => {
    const empty = await opened('one\n\ntwo\n');
    expect(await empty.apply([lines(2, 2, '', 'a'), lines(2, 2, '', 'b')])).toEqual({ kind: 'overlapping', indexes: [0, 1] });
    const touching = await opened('onetwo\n');
    expect(statuses(await touching.apply([occurrence('two', 1, 'dos'), occurrence('one', 1, 'uno')]))).toEqual(['0 applied', '1 applied']);
    expect(touching.text()).toBe('unodos\n');
  });

  it('follows each applied change, and replaces no more than what differs', async () => {
    const { world, apply, textAt, text } = await opened('the cat sat\nbye\nlast\n');
    const comment = await world.gateway.transact(DOCUMENT, null, (live) => live.anchorFor({ from: 8, to: 11 }));
    const result = await apply([lines(1, 1, 'the cat sat', 'the bigger dog sat'), lines(3, 3, 'last', ''), lines(2, 2, 'bye', 'bye')]);
    if (result.kind !== 'evaluated') throw new Error(result.kind);
    const places = await Promise.all(result.outcomes.map((outcome) => (outcome.status === 'applied' && outcome.range !== null ? textAt(outcome.range) : null)));
    expect(places[0]).toBe('bigger dog');
    expect(text()).toBe('the bigger dog sat\nbye\n\n');
    expect(await textAt(comment)).toBe('sat');
    expect(world.gateway.changes).toEqual([expect.objectContaining({ replaces: 2 })]);
  });

  it('points at nothing for a change whose text is as wanted already, and changes nothing', async () => {
    const { world, version, apply, text } = await opened('one\ntwo\n');
    await world.publisher.publish({
      sessionId: 'own',
      projectId: DOCUMENT.projectId,
      grantId: GRANT,
      files: [{ yjsStateId: DOCUMENT.yjsStateId, fileNodeId: FileNodeId.create('550e8400-e29b-41d4-a716-446655440058') }],
      agentName: 'Claude',
      onBehalfOf: 'Alice',
      activity: 'EDITING',
      claims: [],
      cursor: null,
      lastRequestAt: new Date(0),
    });
    expect(await apply([lines(1, 1, 'one', 'one')])).toEqual({
      kind: 'evaluated',
      version,
      outcomes: [{ index: 0, status: 'applied', range: null }],
      removedChars: 0,
      documentChars: 8,
    });
    expect(text()).toBe('one\ntwo\n');
    expect(world.gateway.changes).toEqual([]);
    const cursors = await cursorsOf(world);
    expect(cursors.get('own')).toBeNull();
  });

  it('points a removal at its place, not at the text people wrote around it', async () => {
    const { world, apply, text } = await opened('keep this, drop that, keep this too\n');
    const result = await apply([lines(1, 1, 'keep this, drop that, keep this too', 'keep this, keep this too')]);
    if (result.kind !== 'evaluated' || result.outcomes[0].status !== 'applied' || result.outcomes[0].range === null) throw new Error('not applied');
    const { range } = result.outcomes[0];
    expect(text()).toBe('keep this, keep this too\n');
    const place = await world.gateway.transact(DOCUMENT, null, (live) => live.resolve(range));
    expect(place).toEqual({ from: 11, to: 11 });
  });

  it('reads and writes line breaks the way the live text has them', async () => {
    const { apply, text } = await opened('one\ntwo\n');
    expect(statuses(await apply([{ anchor: { kind: 'occurrence', text: 'one\r\ntwo', n: 1 }, expected: 'one\r\ntwo', replacement: '1\r\n2\r3' }]))).toEqual([
      '0 applied',
    ]);
    expect(text()).toBe('1\n2\n3\n');
  });

  describe('where the agent is seen', () => {
    const FILE = FileNodeId.create('550e8400-e29b-41d4-a716-446655440058');
    const shown = (sessionId: string, grantId: AgentGrantId, document = DOCUMENT.yjsStateId): AgentPresenceEntry => ({
      sessionId,
      projectId: DOCUMENT.projectId,
      grantId,
      files: [{ yjsStateId: document, fileNodeId: FILE }],
      agentName: 'Claude',
      onBehalfOf: 'Alice',
      activity: 'EDITING',
      claims: [],
      cursor: null,
      lastRequestAt: new Date(0),
    });
    it('moves to the last text it changed, in its own sessions on the document', async () => {
      const { world, apply, textAt } = await opened('one\ntwo\nthree');
      await world.publisher.publish(shown('own', GRANT));
      await world.publisher.publish(shown('elsewhere', GRANT, YjsStateId.create('550e8400-e29b-41d4-a716-446655440057')));
      await world.publisher.publish(shown('foreign', OTHER_GRANT));
      await apply([lines(1, 1, 'one', 'ONE'), lines(3, 3, 'three', 'THREE')]);
      const cursors = await cursorsOf(world);
      const cursor = cursors.get('own') ?? null;
      expect(cursor?.yjsStateId).toBe(DOCUMENT.yjsStateId);
      expect(cursor && (await textAt(cursor.anchor))).toBe('THREE');
      expect(cursors.get('elsewhere')).toBeNull();
      expect(cursors.get('foreign')).toBeNull();
    });

    it('stays where it was when nothing was changed', async () => {
      const { world, apply } = await opened('one');
      await world.publisher.publish(shown('own', GRANT));
      await apply([lines(1, 1, 'other', 'x')]);
      const cursors = await cursorsOf(world);
      expect(cursors.get('own')).toBeNull();
    });

    it('does not undo or hide a change that is in the document when showing it fails', async () => {
      const { world, apply, text } = await opened('one');
      world.publisher.entries = () => Promise.reject(new Error('channel down'));
      expect(await apply([lines(1, 1, 'one', 'ONE')])).toMatchObject({ kind: 'evaluated', outcomes: [{ status: 'applied' }] });
      expect(text()).toBe('ONE');
    });
  });
});
