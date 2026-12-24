import { DeadlineExceededError, CollaborativeDocumentUnavailableError } from '../../../src';
import { ALICE, DOCUMENT, GRANT, PROJECT } from './live-world';
import { EDITOR, FILE, presenceWorld, SECOND, WRITER } from './presence-world';

const MINUTE = 60_000;

describe('UpdateAgentPresenceUseCase', () => {
  it('shows a session with its files, names, activity and claims', async () => {
    const world = await presenceWorld();
    const result = await world.show('s1', WRITER, [world.lines(2, 3)]);
    expect(result).toEqual({ success: true, value: { refused: [] } });
    const [entry] = await world.publisher.entries();
    expect(entry).toMatchObject({ sessionId: 's1', projectId: PROJECT, ...WRITER, cursor: null, lastRequestAt: world.clock.now() });
    expect(entry.files[0].fileNodeId).toBe(FILE);
    expect(await world.claimedText('s1')).toEqual(['bbbb\ncccc']);
  });

  it('shows nothing and takes nothing when one of the claims is refused, and says who holds it until when', async () => {
    const world = await presenceWorld();
    await world.show('s1', WRITER, [world.lines(2, 3)]);
    const until = new Date(world.clock.now().getTime() + 5 * MINUTE);
    world.clock.advance(MINUTE);
    const refused = world.lines(3, 4);
    const result = await world.show('s2', EDITOR, [world.lines(5, 6), refused, world.lines(1, 1, SECOND)]);
    expect(result).toEqual({ success: true, value: { refused: [{ ...refused, heldBy: { agentName: 'Writer', onBehalfOf: 'Alice', until } }] } });
    const entries = await world.publisher.entries();
    expect(entries.map(({ sessionId }) => sessionId)).toEqual(['s1']);
    for (const document of [DOCUMENT, SECOND]) {
      const live = await world.claims.liveFor(document, world.clock.now());
      expect(live.every(({ sessionId }) => sessionId === 's1')).toBe(true);
    }
  });

  it('puts new claims in place of the old ones, or keeps the old ones when a new one is refused', async () => {
    const world = await presenceWorld();
    await world.show('s1', WRITER, [world.lines(1, 1)]);
    await world.show('s2', EDITOR, [world.lines(5, 5)]);
    await world.show('s2', { ...EDITOR, activity: 'PROPOSING' }, [world.lines(4, 4), world.lines(1, 2)]);
    expect(await world.claimedText('s2')).toEqual(['eeee']);
    const [, shown] = await world.publisher.entries();
    expect(shown?.activity).toBe('EDITING');
    await world.show('s2', EDITOR, [world.lines(4, 5)]);
    expect(await world.claimedText('s2')).toEqual(['dddd\neeee']);
    await world.show('s2', EDITOR, []);
    expect(await world.claimedText('s2')).toEqual([]);
    expect(await world.claims.liveFor(DOCUMENT, world.clock.now())).toHaveLength(1);
  });

  it('keeps and renews the claims and the place of the last change when a request names no claims', async () => {
    const world = await presenceWorld();
    await world.show('s1', WRITER, [world.lines(2, 2)]);
    const [first] = await world.publisher.entries();
    const cursor = { yjsStateId: DOCUMENT.yjsStateId, anchor: new Uint8Array([1]) };
    await world.publisher.publish({ ...first, cursor });
    world.clock.advance(4 * MINUTE);
    await world.show('s1', WRITER);
    world.clock.advance(4 * MINUTE);
    const [claim] = await world.claims.liveFor(DOCUMENT, world.clock.now());
    expect(claim.expiresAt.getTime() - world.clock.now().getTime()).toBe(MINUTE);
    const [entry] = await world.publisher.entries();
    expect(entry.claims).toHaveLength(1);
    expect(entry.cursor).toEqual(cursor);
    expect(world.clock.now().getTime() - entry.lastRequestAt.getTime()).toBe(4 * MINUTE);
  });

  it('claims text where it is now when people wrote since the agent read it', async () => {
    const world = await presenceWorld();
    await world.write(ALICE, 0, 0, 'new line\n');
    await world.write(ALICE, 16, 16, 'X');
    await world.show('s1', WRITER, [world.lines(2, 3)]);
    expect(await world.claimedText('s1')).toEqual(['bbXbb\ncccc']);
  });

  it('judges a claim by where the held ones are now, not where they were taken', async () => {
    const world = await presenceWorld();
    await world.show('s1', WRITER, [world.lines(3, 3)]);
    await world.write(ALICE, 0, 0, 'new line\n');
    const now = await world.versionOf(DOCUMENT);
    const at = (from: number, to: number) => ({ ...world.lines(1, 1, DOCUMENT, now), from, to });
    const [free, held] = [at(14, 18), at(19, 23)];
    expect(await world.show('s2', EDITOR, [free])).toMatchObject({ value: { refused: [] } });
    expect(await world.show('s2', EDITOR, [held])).toMatchObject({ value: { refused: [held] } });
  });

  it('gives a region two agents ask for at once to one of them', async () => {
    const world = await presenceWorld();
    const results = await Promise.all([world.show('s1', WRITER, [world.lines(1, 2)]), world.show('s2', EDITOR, [world.lines(2, 3)])]);
    expect(results.map((result) => result.success ? result.value.refused.length : null).toSorted()).toEqual([0, 1]);
    expect(await world.publisher.entries()).toHaveLength(1);
  });

  it('answers "unavailable" and shows nothing when the version of a claim is forgotten, or typing never pauses', async () => {
    const world = await presenceWorld();
    const old = await world.show('s1', WRITER, [world.lines(1, 1, DOCUMENT, world.start - 1)]);
    expect(!old.success && old.error).toBeInstanceOf(CollaborativeDocumentUnavailableError);
    world.gateway.beforeTransact = () => {
      void world.journal.append(DOCUMENT, { author: ALICE, edits: [{ from: 0, to: 0, insert: 'x', removed: '' }] }, world.clock.now());
    };
    const busy = await world.show('s1', WRITER, [world.lines(1, 1)]);
    expect(!busy.success && busy.error).toBeInstanceOf(CollaborativeDocumentUnavailableError);
    expect(await world.publisher.entries()).toEqual([]);
    expect(await world.claims.liveFor(DOCUMENT, world.clock.now())).toEqual([]);
  });

  it('does nothing once its deadline has passed', async () => {
    const world = await presenceWorld();
    const request = world.request('s1', { ...WRITER, claims: [] });
    world.clock.advance(1001);
    const result = await world.updatePresence.execute(request);
    expect(!result.success && result.error).toBeInstanceOf(DeadlineExceededError);
    expect(await world.publisher.entries()).toEqual([]);
  });

  it('takes a removed session away with its claims, and nobody else', async () => {
    const world = await presenceWorld();
    await world.show('s1', WRITER, [world.lines(1, 1)]);
    await world.show('s2', EDITOR, [world.lines(2, 2)]);
    await world.updatePresence.execute(world.request('s1', null));
    const entries = await world.publisher.entries();
    expect(entries.map(({ sessionId }) => sessionId)).toEqual(['s2']);
    const claims = await world.claims.liveFor(DOCUMENT, world.clock.now());
    expect(claims.map(({ sessionId }) => sessionId)).toEqual(['s2']);
  });

  it('stops showing a claim the moment it lapses, and the session ten minutes after its last request', async () => {
    const world = await presenceWorld();
    await world.show('s1', WRITER, [world.lines(1, 1)]);
    world.clock.advance(5 * MINUTE - 1);
    expect(await world.updatePresence.expire()).toEqual({ sessions: 0, claims: 0 });
    expect(await world.claimedText('s1')).toEqual(['aaaa']);
    world.clock.advance(1);
    expect(await world.updatePresence.expire()).toEqual({ sessions: 0, claims: 1 });
    expect(await world.claimedText('s1')).toEqual([]);
    world.clock.advance(5 * MINUTE - 1);
    expect(await world.updatePresence.expire()).toEqual({ sessions: 0, claims: 0 });
    world.clock.advance(1);
    expect(await world.updatePresence.expire()).toEqual({ sessions: 1, claims: 0 });
    expect(await world.publisher.entries()).toEqual([]);
  });

  it('lets the claims of a grant itself overlap', async () => {
    const world = await presenceWorld();
    await world.show('s1', WRITER, [world.lines(1, 2)]);
    expect(await world.show('s3', { ...WRITER, grantId: GRANT }, [world.lines(2, 3)])).toMatchObject({ value: { refused: [] } });
  });
});
