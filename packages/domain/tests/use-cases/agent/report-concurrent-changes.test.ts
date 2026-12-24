import { CollaborativeDocumentUnavailableError } from '../../../src';
import type { OpenEditSessionInput, RevisionAuthor } from '../../../src';
import { AUDIT_AUTHZ_DENIED } from '../../../src/audit-actions';
import { GRANT, NOW, OTHER_PROJECT, PROJECT, USER } from './agent-read-world';
import { CHAPTER, COLLEAGUE, liveDocument, OTHER_GRANT, REQUEST, sessionWorld, type SessionWorld } from './agent-session-world';

const HUMAN: RevisionAuthor = { kind: 'user', userId: COLLEAGUE, grantId: null };
const OWN: RevisionAuthor = { kind: 'agent', userId: USER, grantId: GRANT };
const OTHER_AGENT: RevisionAuthor = { kind: 'agent', userId: USER, grantId: OTHER_GRANT };

async function openedOn(world: SessionWorld, change: Partial<OpenEditSessionInput> = {}): Promise<void> {
  const result = await world.open.execute(REQUEST, { projectId: PROJECT, fileNodeIds: [world.chapter], regions: [], activity: 'EDITING', ...change });
  if (!result.success) throw result.error;
}

/** Changes the word "First" or "Second" of the chapter, one minute later. */
function retype(world: SessionWorld, word: string, by: RevisionAuthor = HUMAN): void {
  world.clock.advance(60_000);
  const at = (world.collaboration.contentOf(world.chapterText) ?? '').indexOf(word);
  world.collaboration.type(world.chapterText, by, [{ from: at, to: at + word.length, insert: `${word}!` }]);
}

describe('ReportConcurrentChanges', () => {
  it('says nothing, and asks the live side nothing, for an agent without an open session', async () => {
    const world = await sessionWorld();
    retype(world, 'First');
    expect(await world.report.execute(REQUEST)).toBeNull();
    expect(world.collaboration.reports).toEqual([]);
  });

  it('tells who changed which lines since the agent last saw the file, and what reaches into its regions', async () => {
    const world = await sessionWorld();
    await openedOn(world, { regions: [{ fileNodeId: world.chapter, place: { kind: 'section', id: '_two' } }] });
    retype(world, 'First');
    retype(world, 'Second', OTHER_AGENT);
    retype(world, 'Second', OWN);
    const file = { projectId: PROJECT, fileNodeId: world.chapter, path: 'chapters/one.adoc', gone: false };
    expect(await world.report.execute(REQUEST)).toEqual({
      files: 1,
      overlapping: 1,
      changes: [
        { ...file, by: { displayName: 'Bo', kind: 'person' }, at: new Date(NOW.getTime() + 60_000), lines: { from: 5, to: 5 }, overlapsClaim: false },
        { ...file, by: { displayName: 'Writer', kind: 'agent' }, at: new Date(NOW.getTime() + 120_000), lines: { from: 9, to: 9 }, overlapsClaim: true },
      ],
    });
  });

  it('answers zero when nobody else changed anything', async () => {
    const world = await sessionWorld();
    await openedOn(world);
    retype(world, 'First', OWN);
    expect(await world.report.execute(REQUEST)).toEqual({ files: 0, overlapping: 0, changes: [] });
  });

  it('keeps the session, its claims and what people see alive for another ten minutes', async () => {
    const world = await sessionWorld();
    await openedOn(world);
    world.clock.advance(9 * 60_000);
    await world.report.execute(REQUEST);
    world.clock.advance(9 * 60_000);
    expect(await world.report.execute(REQUEST)).not.toBeNull();
  });

  it('gives up the claims of an agent that lost the right to change text, and goes on telling it what changes', async () => {
    const world = await sessionWorld();
    await openedOn(world, { regions: [{ fileNodeId: world.chapter, place: { kind: 'section', id: '_two' } }] });
    await world.grants.change(GRANT, (stored) => stored.changeAccess({ scopes: ['files:read'] }, world.clock.now()));
    retype(world, 'Second');
    expect(await world.report.execute(REQUEST)).toMatchObject({ files: 1, overlapping: 0 });
    const present = await world.collaboration.presence(PROJECT, world.chapter);
    expect(present).toMatchObject({ success: true, value: { agents: [{ claims: [] }] } });
  });

  it('says that a file changed too long ago to tell how', async () => {
    const world = await sessionWorld();
    await openedOn(world);
    retype(world, 'First');
    world.collaboration.forgetJournal(world.chapterText);
    expect(await world.report.execute(REQUEST)).toMatchObject({ files: 1, changes: [{ by: null, at: null, lines: null, gone: false, overlapsClaim: false }] });
  });

  it('asks the live side once, whatever the number of sessions and files, and lists each change once', async () => {
    const world = await sessionWorld();
    const other = await world.textFile(PROJECT, 'chapters/two.adoc', 'Two', 600);
    const elsewhere = await world.textFile(OTHER_PROJECT, 'a.adoc', 'A', 620);
    await openedOn(world, { fileNodeIds: [world.chapter, other], regions: [{ fileNodeId: world.chapter, place: { kind: 'lines', from: 5, to: 5 } }] });
    world.clock.advance(1);
    await openedOn(world, { fileNodeIds: [world.chapter] });
    world.clock.advance(1);
    await openedOn(world, { projectId: OTHER_PROJECT, fileNodeIds: [elsewhere] });
    retype(world, 'First');
    world.collaboration.type(liveDocument(OTHER_PROJECT, 620), HUMAN, [{ from: 0, to: 0, insert: 'B' }]);
    const report = await world.report.execute(REQUEST);
    expect(world.collaboration.reports).toHaveLength(1);
    expect(report).toMatchObject({ files: 2, overlapping: 1 });
    expect(report?.changes.map(({ path, overlapsClaim }) => [path, overlapsClaim])).toEqual([['chapters/one.adoc', true], ['a.adoc', false]]);
  });

  it('lists at most a hundred changes but counts every file', async () => {
    const world = await sessionWorld();
    const long = await world.textFile(PROJECT, 'chapters/long.adoc', Array.from({ length: 300 }, () => 'x').join('\n'), 600);
    await openedOn(world, { fileNodeIds: [long, world.chapter] });
    world.clock.advance(1000);
    world.collaboration.type(liveDocument(PROJECT, 600), HUMAN, Array.from({ length: 150 }, (_, line) => ({ from: line * 4, to: line * 4 + 1, insert: 'y' })));
    retype(world, 'First');
    const report = await world.report.execute(REQUEST);
    expect(report?.files).toBe(2);
    expect(report?.changes).toHaveLength(100);
  });

  it('answers the same for a deleted file and one moved out of its paths, and shows the agent in neither', async () => {
    const world = await sessionWorld({ grant: { pathPatterns: ['chapters/**', 'notes/**'] } });
    const moved = await world.textFile(PROJECT, 'chapters/two.adoc', 'Two', 600);
    await openedOn(world, { fileNodeIds: [world.chapter, moved] });
    await world.fileNodes.delete(world.chapter);
    await world.grants.change(GRANT, (stored) => stored.changeAccess({ pathPatterns: ['notes/**'] }, world.clock.now()));
    const report = await world.report.execute(REQUEST);
    const gone = { projectId: PROJECT, path: null, gone: true, by: null, at: null, lines: null, overlapsClaim: false };
    expect(report).toEqual({ files: 2, overlapping: 0, changes: [{ ...gone, fileNodeId: world.chapter }, { ...gone, fileNodeId: moved }] });
    expect(world.collaboration.sessions()).toEqual([]);
    expect(world.collaboration.reports).toEqual([]);
    expect(await world.report.execute(REQUEST)).toBeNull();
  });

  it('says nothing of a project the agent may no longer read, takes it out of the editor there and records the refusal once', async () => {
    const world = await sessionWorld();
    await openedOn(world);
    retype(world, 'First');
    await world.grants.change(GRANT, (stored) => stored.removeProject(PROJECT, 'USER_REMOVED', world.clock.now()));
    expect(await world.report.execute(REQUEST)).toBeNull();
    expect(world.collaboration.sessions()).toEqual([]);
    await world.report.execute(REQUEST);
    const recorded = await world.audit.findAll();
    expect(recorded.filter(({ action }) => action === AUDIT_AUTHZ_DENIED)).toHaveLength(1);
  });

  it('says nothing when the access ends while the live side answers, and leaves nobody in the editor', async () => {
    const world = await sessionWorld();
    await openedOn(world);
    retype(world, 'First');
    const ask = world.collaboration.reportSessions.bind(world.collaboration);
    world.collaboration.reportSessions = async (sessions, deadline) => {
      const answer = await ask(sessions, deadline);
      await world.grants.change(GRANT, (stored) => stored.pause('USER', world.clock.now()));
      return answer;
    };
    expect(await world.report.execute(REQUEST)).toBeNull();
    expect(world.collaboration.sessions()).toEqual([]);
  });

  it('leaves nobody in the editor when the access ends and the answer of the live side is lost', async () => {
    const world = await sessionWorld();
    await openedOn(world);
    const ask = world.collaboration.reportSessions.bind(world.collaboration);
    world.collaboration.reportSessions = async (sessions, deadline) => {
      await ask(sessions, deadline);
      await world.grants.change(GRANT, (stored) => stored.pause('USER', world.clock.now()));
      return { success: false, error: new CollaborativeDocumentUnavailableError() };
    };
    expect(await world.report.execute(REQUEST)).toBeNull();
    expect(world.collaboration.sessions()).toEqual([]);
  });

  it('does not bring back a session that is closed while the live side answers', async () => {
    const world = await sessionWorld();
    await openedOn(world);
    const ask = world.collaboration.reportSessions.bind(world.collaboration);
    world.collaboration.reportSessions = async (sessions, deadline) => {
      await world.sessions.closeAll({ kind: 'grant', grantId: GRANT }, world.clock.now());
      return ask(sessions, deadline);
    };
    expect(await world.report.execute(REQUEST)).toBeNull();
    expect(world.collaboration.sessions()).toEqual([]);
  });

  it('says nothing when the live side does not answer', async () => {
    const world = await sessionWorld();
    await openedOn(world);
    retype(world, 'First');
    world.collaboration.failNext('unavailable');
    expect(await world.report.execute(REQUEST)).toBeNull();
    expect(world.collaboration.contentOf(world.chapterText)).not.toBe(CHAPTER);
  });
});
