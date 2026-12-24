import * as Y from 'yjs';
import { AGENT_EDIT_SESSION_LIFETIME_MS, EDIT_SESSION_FILES_MAX, EDIT_SESSION_REGIONS_MAX, OPEN_EDIT_SESSIONS_MAX, ProjectId, REGION_CLAIM_LIFETIME_MS } from '@asciidocollab/domain';
import { readAgentAwareness } from '@asciidocollab/shared';
import { APPLY_ANCHORED_EDITS_PATH } from '../src/anchored-edit-endpoint';
import { READ_VERSIONED_PATH } from '../src/internal-edit-server';
import { AGENT_PRESENCE_PATH, CHANGES_SINCE_PATH, PRESENCE_READ_PATH, SESSION_CHANGES_PATH } from '../src/presence-endpoints';
import { IDS, liveServer } from './helpers/live-world';
import { until } from './helpers/until';

const { projectId, yjsStateId, fileNodeId, userId, otherUserId, grantId, otherGrantId } = IDS;
const DOCUMENT = { projectId, yjsStateId };
const SESSION = '550e8400-e29b-41d4-a716-446655440101';
const OTHER_SESSION = '550e8400-e29b-41d4-a716-446655440102';
const TEXT = 'first\nsecond\nthird\nfourth\n';
const PRESENCE = { grantId, files: [{ yjsStateId, fileNodeId }], agentName: 'Claude', onBehalfOf: 'Alice', activity: 'EDITING' };
const OTHER_PRESENCE = { ...PRESENCE, grantId: otherGrantId, agentName: 'Codex', onBehalfOf: 'Bob' };

type World = Awaited<ReturnType<typeof liveServer>>;

/** A claim of whole lines of the text the tests start with. */
function lines(baseVersion: number, from: number, to: number) {
  const starts = [0, 6, 13, 19];
  const ends = [5, 12, 18, 25];
  return { yjsStateId, baseVersion, from: starts[from - 1], to: ends[to - 1] };
}

describe('the presence endpoints', () => {
  let world: World;
  beforeEach(async () => {
    world = await liveServer(TEXT);
  });
  afterEach(() => world.close());

  const soon = () => world.now() + 60_000;
  async function version(): Promise<number> {
    const read = await world.post(READ_VERSIONED_PATH, DOCUMENT);
    return read.body.version;
  }
  const show = (sessionId: string, presence: object, claims?: object[]) =>
    world.post(AGENT_PRESENCE_PATH, { projectId, sessionId, upsert: { ...presence, ...(claims && { claims }) }, deadline: soon() });
  const agentsShown = () => [...(world.loaded()?.awareness.getStates().values() ?? [])].flatMap((state) => readAgentAwareness(state) ?? []);

  describe('agent-presence', () => {
    it('records a plain request of an agent, with the file or without', async () => {
      const touch = { projectId, touch: { grantId, fileNodeId }, deadline: soon() };
      const touched = await world.post(AGENT_PRESENCE_PATH, touch);
      expect(touched.body).toEqual({ ok: true, refused: [] });
      await world.post(AGENT_PRESENCE_PATH, { ...touch, touch: { grantId: otherGrantId } });
      const active = await world.activity.activeAgents(ProjectId.create(projectId), new Date(world.now()));
      expect(active.map((agent) => [agent.grantId.value, agent.fileNodeIds.map((id) => id.value)])).toEqual(
        expect.arrayContaining([[grantId, [fileNodeId]], [otherGrantId, []]]),
      );
      expect(agentsShown()).toEqual([]);
    });

    it('does nothing past the deadline', async () => {
      const late = { projectId, touch: { grantId, fileNodeId }, deadline: world.now() - 1 };
      const answer = await world.post(AGENT_PRESENCE_PATH, late);
      expect(answer.body).toEqual({ deadlineExceeded: true });
      expect(await world.activity.activeAgents(ProjectId.create(projectId), new Date(world.now()))).toEqual([]);
    });

    it('shows a session with its claims, refuses another agent’s over them, and frees them when it is removed', async () => {
      const reader = await world.browse();
      const read = await version();
      const shown = await show(SESSION, PRESENCE, [lines(read, 2, 3)]);
      expect(shown.body).toEqual({ ok: true, refused: [] });
      expect(agentsShown()).toMatchObject([{ sessionId: SESSION, claimedRanges: [{ yjsStateId }] }]);
      const isoTime = expect.stringMatching(/^\d{4}-.*Z$/);
      const refused = await show(OTHER_SESSION, OTHER_PRESENCE, [lines(read, 3, 4)]);
      expect(refused.body).toEqual({
        ok: true,
        refused: [{ ...lines(read, 3, 4), heldBy: { agentName: 'Claude', onBehalfOf: 'Alice', until: isoTime } }],
      });
      expect(agentsShown()).toHaveLength(1);

      await world.post(AGENT_PRESENCE_PATH, { projectId, sessionId: SESSION, remove: true, deadline: soon() });
      expect(agentsShown()).toEqual([]);
      const again = await show(OTHER_SESSION, OTHER_PRESENCE, [lines(read, 3, 4)]);
      expect(again.body.refused).toEqual([]);
      await until(() => [...(reader.awareness?.getStates().values() ?? [])].some((state) => readAgentAwareness(state)?.user.agentName === 'Codex'));
    });

    it('keeps the claims of a session that is shown again without any, and drops them for an empty list', async () => {
      await world.browse();
      await show(SESSION, PRESENCE, [lines(await version(), 1, 1)]);
      await show(SESSION, { ...PRESENCE, activity: 'PROPOSING' });
      expect(agentsShown()).toMatchObject([{ activity: 'PROPOSING', claimedRanges: [{ yjsStateId }] }]);
      await show(SESSION, PRESENCE, []);
      expect(agentsShown()).toMatchObject([{ claimedRanges: [] }]);
    });

    it('answers 503 when the claimed text cannot be found any more', async () => {
      const answer = await show(SESSION, PRESENCE, [{ ...lines(1, 1, 1), baseVersion: 1 }]);
      expect(answer).toMatchObject({ status: 503, body: { error: 'unavailable' } });
    });

    const claim = { yjsStateId, baseVersion: 1, from: 0, to: 2 };
    it.each([
      ['no JSON', '{bad'],
      ['a list', []],
      ['no deadline', { projectId, touch: { grantId } }],
      ['a bad project', { projectId: 'p', touch: { grantId }, deadline: 1 }],
      ['nothing to do', { projectId, deadline: 1 }],
      ['a touch by nobody', { projectId, touch: {}, deadline: 1 }],
      ['a touch of a bad file', { projectId, touch: { grantId, fileNodeId: 7 }, deadline: 1 }],
      ['a session without an id', { projectId, upsert: PRESENCE, deadline: 1 }],
      ['a session with a bad id', { projectId, sessionId: 's', upsert: PRESENCE, deadline: 1 }],
      ['a removal of no session', { projectId, remove: true, deadline: 1 }],
      ['showing and removing at once', { projectId, sessionId: SESSION, upsert: PRESENCE, remove: true, deadline: 1 }],
      ['no name', { projectId, sessionId: SESSION, upsert: { ...PRESENCE, agentName: undefined }, deadline: 1 }],
      ['no files', { projectId, sessionId: SESSION, upsert: { ...PRESENCE, files: undefined }, deadline: 1 }],
      ['a bad file', { projectId, sessionId: SESSION, upsert: { ...PRESENCE, files: [{ yjsStateId }] }, deadline: 1 }],
      ['too many files', { projectId, sessionId: SESSION, upsert: { ...PRESENCE, files: Array.from({ length: EDIT_SESSION_FILES_MAX + 1 }, () => PRESENCE.files[0]) }, deadline: 1 }],
      ['an unknown activity', { projectId, sessionId: SESSION, upsert: { ...PRESENCE, activity: 'SLEEPING' }, deadline: 1 }],
      ['a claim without a version', { projectId, sessionId: SESSION, upsert: { ...PRESENCE, claims: [{ yjsStateId, from: 0, to: 2 }] }, deadline: 1 }],
      ['a claim that ends before it starts', { projectId, sessionId: SESSION, upsert: { ...PRESENCE, claims: [{ ...claim, from: 3 }] }, deadline: 1 }],
      ['too many claims', { projectId, sessionId: SESSION, upsert: { ...PRESENCE, claims: Array.from({ length: EDIT_SESSION_REGIONS_MAX + 1 }, () => claim) }, deadline: 1 }],
    ])('refuses %s', async (_name, body) => {
      const answer = await world.post(AGENT_PRESENCE_PATH, body);
      expect(answer.status).toBe(400);
    });
  });

  describe('changes-since', () => {
    it('tells who changed which lines and what they say now, never what was there before', async () => {
      const read = await version();
      const browser = await world.browse();
      browser.document.getText('codemirror').delete(6, 6);
      browser.document.getText('codemirror').insert(6, 'typed');
      await until(() => world.loaded()?.getText('codemirror').toString().includes('typed') === true);
      const answer = await world.post(CHANGES_SINCE_PATH, { ...DOCUMENT, since: read });
      expect(answer.body).toEqual({
        version: expect.any(Number),
        changes: [{ by: { kind: 'user', userId }, at: expect.stringMatching(/Z$/), lines: [2, 2], text: 'typed', overlapsClaim: false }],
      });
      expect(answer.raw).not.toContain('second');
      expect(answer.raw).not.toContain('removed');
    });

    it('leaves the asking agent’s own changes out and names another agent’s grant', async () => {
      const read = await version();
      await world.post(APPLY_ANCHORED_EDITS_PATH, {
        ...DOCUMENT,
        baseVersion: read,
        mode: 'atomic',
        attribution: { userId, grantId, agentName: 'Claude' },
        edits: [{ anchor: { lines: [1, 1] }, expected: 'first', replacement: 'FIRST' }],
        deadline: soon(),
      });
      const own = await world.post(CHANGES_SINCE_PATH, { ...DOCUMENT, since: read, excludeGrantId: grantId });
      expect(own.body.changes).toEqual([]);
      const others = await world.post(CHANGES_SINCE_PATH, { ...DOCUMENT, since: read, excludeGrantId: otherGrantId });
      expect(others.body.changes).toMatchObject([{ by: { kind: 'agent', userId, grantId }, text: 'FIRST' }]);
    });

    it('says when the version is older than the journal', async () => {
      await version();
      const answer = await world.post(CHANGES_SINCE_PATH, { ...DOCUMENT, since: 1 });
      expect(answer.body).toEqual({ tooOld: true, version: expect.any(Number), overlapsClaim: false });
    });

    it.each([
      ['no version', DOCUMENT],
      ['a bad document', { projectId, yjsStateId: 'x', since: 1 }],
      ['a bad grant', { ...DOCUMENT, since: 1, excludeGrantId: 'x' }],
      ['no JSON', 'x'],
    ])('refuses %s', async (_name, body) => {
      const answer = await world.post(CHANGES_SINCE_PATH, body);
      expect(answer.status).toBe(400);
    });
  });

  describe('session-changes', () => {
    const session = (sessionId: string, presence: object, since: number) => ({ projectId, sessionId, presence, mayClaim: true, seen: [{ yjsStateId, version: since }] });

    it('renews the sessions and says what others changed, without any text, and where it reaches into a claim', async () => {
      const read = await version();
      const browser = await world.browse();
      await show(SESSION, PRESENCE, [lines(read, 2, 2)]);
      world.advance(REGION_CLAIM_LIFETIME_MS - 1000);
      browser.document.getText('codemirror').insert(6, 'my ');
      browser.document.getText('codemirror').insert(0, 'my ');
      await until(() => world.loaded()?.getText('codemirror').toString().startsWith('my first\nmy second') === true);
      const answer = await world.post(SESSION_CHANGES_PATH, { sessions: [session(SESSION, PRESENCE, read)], deadline: soon() });
      const by = { kind: 'user', userId };
      expect(answer.body).toEqual({
        documents: [
          {
            sessionId: SESSION,
            yjsStateId,
            version: expect.any(Number),
            changes: [
              { by, at: expect.any(String), lines: [1, 1], text: null, overlapsClaim: false },
              { by, at: expect.any(String), lines: [2, 2], text: null, overlapsClaim: true },
            ],
          },
        ],
      });
      expect(answer.raw).not.toContain('second');
      world.advance(REGION_CLAIM_LIFETIME_MS - 1000);
      const refused = await show(OTHER_SESSION, OTHER_PRESENCE, [lines(read, 2, 2)]);
      expect(refused.body.refused).toHaveLength(1);
    });

    it('gives up what a session holds once its agent may not claim any more', async () => {
      const read = await version();
      await show(SESSION, PRESENCE, [lines(read, 2, 2)]);
      await world.post(SESSION_CHANGES_PATH, { sessions: [{ ...session(SESSION, PRESENCE, read), mayClaim: false }], deadline: soon() });
      const taken = await show(OTHER_SESSION, OTHER_PRESENCE, [lines(read, 2, 2)]);
      expect(taken.body.refused).toEqual([]);
    });

    it('does nothing past the deadline', async () => {
      const answer = await world.post(SESSION_CHANGES_PATH, { sessions: [session(SESSION, PRESENCE, 1)], deadline: world.now() - 1 });
      expect(answer.body).toEqual({ deadlineExceeded: true });
      expect(await world.publisher.entries()).toEqual([]);
    });

    it.each([
      ['no sessions list', { deadline: 1 }],
      ['no deadline', { sessions: [] }],
      ['more sessions than an agent may have open', { sessions: Array.from({ length: OPEN_EDIT_SESSIONS_MAX + 1 }, () => session(SESSION, PRESENCE, 1)), deadline: 1 }],
      ['a session without what it shows', { sessions: [{ projectId, sessionId: SESSION, mayClaim: true, seen: [] }], deadline: 1 }],
      ['a session that names no versions', { sessions: [{ projectId, sessionId: SESSION, presence: PRESENCE, mayClaim: true }], deadline: 1 }],
      ['a version that is none', { sessions: [{ ...session(SESSION, PRESENCE, 1), seen: [{ yjsStateId, version: 'x' }] }], deadline: 1 }],
      ['a session that does not say whether it may claim', { sessions: [{ projectId, sessionId: SESSION, presence: PRESENCE, seen: [] }], deadline: 1 }],
      ['no JSON', 'x'],
    ])('refuses %s', async (_name, body) => {
      const answer = await world.post(SESSION_CHANGES_PATH, body);
      expect(answer.status).toBe(400);
    });
  });

  describe('presence-read', () => {
    it('lists the agents with their claimed lines and the people with the line they are in', async () => {
      const reader = await world.browse();
      await world.browse(otherUserId);
      const shared = reader.document.getText('codemirror');
      const caret = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(shared, 14));
      reader.awareness?.setLocalState({ user: { userId: 'somebody-else', name: 'Not Alice' }, cursor: { anchor: caret, head: caret } });
      await until(() => [...(world.loaded()?.awareness.getStates().values() ?? [])].some((state) => state.cursor !== undefined));
      await show(SESSION, PRESENCE, [lines(await version(), 2, 3)]);
      const answer = await world.post(PRESENCE_READ_PATH, { projectId, fileNodeId });
      expect(answer.body).toEqual({
        agents: [{ agentName: 'Claude', onBehalfOf: 'Alice', activity: 'EDITING', claims: [{ lines: [2, 3], until: expect.stringMatching(/Z$/) }] }],
        people: [{ userId, line: 3 }, { userId: otherUserId, line: null }],
      });
    });

    it.each([
      ['a part of the document that is not its text', { type: null, tname: 'made-up', item: null, assoc: 0 }],
      ['a character that never was', { type: null, tname: null, item: { client: 1, clock: 99 }, assoc: 0 }],
      ['no place at all', 'here'],
      ['a broken one', { item: 7 }],
    ])('gives no line for a cursor at %s, and adds nothing to the document', async (_name, head) => {
      const browser = await world.browse();
      const names = [...(world.loaded()?.share.keys() ?? [])];
      browser.awareness?.setLocalState({ user: {}, cursor: { anchor: head, head } });
      await until(() => [...(world.loaded()?.awareness.getStates().values() ?? [])].some((state) => state.cursor !== undefined));
      const answer = await world.post(PRESENCE_READ_PATH, { projectId, fileNodeId });
      expect(answer.body.people).toEqual([{ userId, line: null }]);
      expect([...(world.loaded()?.share.keys() ?? [])]).toEqual(names);
    });

    it('lists nobody in a file without a document', async () => {
      const answer = await world.post(PRESENCE_READ_PATH, { projectId, fileNodeId: SESSION });
      expect(answer.body).toEqual({ agents: [], people: [] });
    });

    it.each([['no file', { projectId }], ['a bad project', { projectId: 'x', fileNodeId }], ['no JSON', 'x']])('refuses %s', async (_name, body) => {
      const answer = await world.post(PRESENCE_READ_PATH, body);
      expect(answer.status).toBe(400);
    });
  });

  it('forgets a silent agent when presence expires', async () => {
    await world.browse();
    await show(SESSION, PRESENCE, []);
    world.advance(AGENT_EDIT_SESSION_LIFETIME_MS);
    expect(await world.updatePresence.expire()).toEqual({ sessions: 1, claims: 0 });
    expect(agentsShown()).toEqual([]);
  });
});
