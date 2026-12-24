import { CollaborativeDocumentUnavailableError } from '../../../src';
import type { RevisionAuthor } from '../../../src';
import { ALICE, DOCUMENT, GRANT } from './live-world';
import { EDITOR, OTHER_GRANT, presenceWorld, WRITER } from './presence-world';

const OWN: RevisionAuthor = { kind: 'agent', userId: ALICE.userId, grantId: GRANT };
const OTHER: RevisionAuthor = { kind: 'agent', userId: ALICE.userId, grantId: OTHER_GRANT };
const ASKED = { excludeGrantId: GRANT, sessionId: null, withText: true };

describe('ReadChangesSinceUseCase', () => {
  it('tells who changed which lines and what they say now', async () => {
    const world = await presenceWorld();
    await world.write(ALICE, 5, 9, 'BB\nbb');
    const at = world.clock.now();
    world.clock.advance(2000);
    await world.write(OTHER, 26, 26, '!');
    const result = await world.readChanges.execute(DOCUMENT, world.start, ASKED);
    expect(result).toEqual({
      success: true,
      value: {
        kind: 'changes',
        version: await world.versionOf(DOCUMENT),
        changes: [
          { by: ALICE, at, lines: { from: 2, to: 3 }, text: 'BB\nbb', overlapsClaim: false },
          { by: OTHER, at: world.clock.now(), lines: { from: 7, to: 7 }, text: '!ffff', overlapsClaim: false },
        ],
      },
    });
  });

  it('never tells what a change removed, nor what was written and removed again', async () => {
    const world = await presenceWorld();
    await world.write(ALICE, 5, 9, 'secret');
    world.clock.advance(2000);
    await world.write(ALICE, 5, 11, '');
    const result = await world.readChanges.execute(DOCUMENT, world.start, ASKED);
    expect(result).toMatchObject({ value: { changes: [{ lines: { from: 2, to: 2 }, text: '' }] } });
    expect(JSON.stringify(result)).not.toMatch(/secret|bbbb/);
  });

  it("leaves out the asking grant's own changes and counts lines after them", async () => {
    const world = await presenceWorld();
    await world.write(ALICE, 5, 9, 'B');
    await world.write(OWN, 0, 0, 'mine\n');
    const result = await world.readChanges.execute(DOCUMENT, world.start, ASKED);
    expect(result).toMatchObject({ value: { changes: [{ by: ALICE, lines: { from: 3, to: 3 } }] } });
    const all = await world.readChanges.execute(DOCUMENT, world.start, { ...ASKED, excludeGrantId: null });
    expect(all.success && all.value.kind === 'changes' && all.value.changes).toHaveLength(2);
  });

  it('says nothing changed when nothing did', async () => {
    const world = await presenceWorld();
    expect(await world.readChanges.execute(DOCUMENT, world.start, ASKED)).toEqual({ success: true, value: { kind: 'changes', version: world.start, changes: [] } });
  });

  it('flags what reaches into a line the session has claimed, and leaves the text out when not asked', async () => {
    const world = await presenceWorld();
    await world.show('s1', WRITER, [world.lines(2, 3)]);
    await world.show('s2', EDITOR, [world.lines(5, 5)]);
    await world.write(ALICE, 26, 26, 'x');
    await world.write(ALICE, 20, 20, 'x');
    await world.write(ALICE, 13, 13, 'x');
    await world.write(ALICE, 0, 0, 'x');
    const result = await world.readChanges.execute(DOCUMENT, world.start, { ...ASKED, sessionId: 's1', withText: false });
    expect(result.success && result.value.kind === 'changes' && result.value.changes.map(({ lines, overlapsClaim, text }) => [lines.from, overlapsClaim, text])).toEqual([
      [1, false, null],
      [3, true, null],
      [5, false, null],
      [6, false, null],
    ]);
  });

  it('flags the removal of a claimed line', async () => {
    const world = await presenceWorld();
    await world.show('s1', WRITER, [world.lines(2, 3)]);
    await world.write(ALICE, 10, 14, '');
    const result = await world.readChanges.execute(DOCUMENT, world.start, { ...ASKED, sessionId: 's1' });
    expect(result).toMatchObject({ value: { changes: [{ overlapsClaim: true }] } });
  });

  it('sends the asker back to the document when the version is forgotten, saying whether it holds a claim there', async () => {
    const world = await presenceWorld();
    await world.show('s1', WRITER, [world.lines(2, 3)]);
    const read = (sessionId: string | null) => world.readChanges.execute(DOCUMENT, world.start - 1, { ...ASKED, sessionId });
    expect(await read('s1')).toEqual({ success: true, value: { kind: 'too_old', version: world.start, overlapsClaim: true } });
    expect(await read('s2')).toMatchObject({ value: { overlapsClaim: false } });
    expect(await read(null)).toMatchObject({ value: { overlapsClaim: false } });
  });

  it('does the same when more places changed than anyone would read', async () => {
    const world = await presenceWorld();
    const edits = Array.from({ length: 1001 }, () => ({ from: 0, to: 0, insert: 'x', removed: '' }));
    const spread = edits.map((edit, index) => ({ ...edit, from: index * 2, to: index * 2 }));
    world.gateway.seed(DOCUMENT, 'y'.repeat(3003));
    await world.journal.append(DOCUMENT, { author: ALICE, edits: spread }, world.clock.now());
    expect(await world.readChanges.execute(DOCUMENT, world.start, ASKED)).toMatchObject({ value: { kind: 'too_old' } });
  });

  it('answers "unavailable" when typing never pauses', async () => {
    const world = await presenceWorld();
    await world.write(ALICE, 0, 0, 'x');
    world.gateway.beforeTransact = () => {
      void world.journal.append(DOCUMENT, { author: ALICE, edits: [{ from: 0, to: 0, insert: 'x', removed: '' }] }, world.clock.now());
    };
    const result = await world.readChanges.execute(DOCUMENT, world.start, ASKED);
    expect(!result.success && result.error).toBeInstanceOf(CollaborativeDocumentUnavailableError);
  });
});
