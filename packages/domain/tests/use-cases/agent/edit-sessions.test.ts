import {
  AgentEditSessionId,
  AgentRefusedError,
  CollaborativeDocumentUnavailableError,
  FileNodeId,
  RegionClaimedError,
  ValidationError,
} from '../../../src';
import type { OpenEditSessionInput, RegionToClaim } from '../../../src';
import {
  AUDIT_AGENT_EDIT_SESSION_CHANGED,
  AUDIT_AGENT_EDIT_SESSION_CLOSED,
  AUDIT_AGENT_EDIT_SESSION_OPENED,
  AUDIT_AUTHZ_DENIED,
} from '../../../src/audit-actions';
import { GRANT, NOW, OTHER_PROJECT, PROJECT, UNGRANTED_PROJECT, USER } from './agent-read-world';
import { OTHER_GRANT, OTHER_REQUEST, REQUEST, sessionWorld, type SessionWorld } from './agent-session-world';

const MINUTE = 60_000;
const MISSING = FileNodeId.create('550e8400-e29b-41d4-a716-446655440999');

/** An opening on the chapter, changed as given. */
function opening(world: SessionWorld, change: Partial<OpenEditSessionInput> = {}): OpenEditSessionInput {
  return { projectId: PROJECT, fileNodeIds: [world.chapter], regions: [], activity: 'EDITING', ...change };
}

const section = (fileNodeId: FileNodeId, id: string): RegionToClaim => ({ fileNodeId, place: { kind: 'section', id } });
const lines = (fileNodeId: FileNodeId, from: number, to: number): RegionToClaim => ({ fileNodeId, place: { kind: 'lines', from, to } });

/** Opens a session that must succeed. */
async function opened(world: SessionWorld, change: Partial<OpenEditSessionInput> = {}, request = REQUEST): Promise<AgentEditSessionId> {
  const result = await world.open.execute(request, opening(world, change));
  if (!result.success) throw result.error;
  return result.value.id;
}

/** The claims people see in the chapter. */
async function claimsShown(world: SessionWorld) {
  const present = await world.collaboration.presence(PROJECT, world.chapter);
  if (!present.success) throw present.error;
  return present.value.agents.map(({ activity, claims }) => ({ activity, lines: claims.map((claim) => claim.lines) }));
}

const errorOf = (result: { success: boolean; error?: unknown }): unknown => (result.success ? null : result.error);
const reasonOf = (result: { success: boolean; error?: unknown }): unknown => {
  const error = errorOf(result);
  return error instanceof AgentRefusedError ? error.refusal.reason : error;
};

describe('OpenEditSession', () => {
  it('opens a session for ten minutes, claims its regions and shows the agent with its person', async () => {
    const world = await sessionWorld();
    const result = await world.open.execute(REQUEST, opening(world, { regions: [section(world.chapter, '_two'), lines(world.chapter, 1, 1)] }));
    expect(result).toMatchObject({
      success: true,
      value: { expiresAt: new Date(NOW.getTime() + 10 * MINUTE), files: [{ fileNodeId: world.chapter, version: NOW.getTime() }] },
    });
    expect(world.collaboration.sessions()).toMatchObject([{ agentName: 'Writer', onBehalfOf: 'Ann', activity: 'EDITING' }]);
    expect(await claimsShown(world)).toEqual([{ activity: 'EDITING', lines: [{ from: 7, to: 9 }, { from: 1, to: 1 }] }]);
    const [stored] = await world.sessions.renewOpen(GRANT, world.clock.now());
    expect(stored.lastSeenOf(world.chapter)).toBe(NOW.getTime());
    const recorded = await world.audit.findAll();
    expect(recorded.find(({ action }) => action === AUDIT_AGENT_EDIT_SESSION_OPENED)).toMatchObject({ userId: USER, projectId: PROJECT, metadata: { via: 'agent', agentName: 'Writer', paths: ['chapters/one.adoc'], regions: 2 } });
    expect(world.collaboration.touches).toEqual([{ grantId: GRANT.value, fileNodeId: world.chapter.value }]);
  });

  it('refuses a region another agent holds, naming its holder and until when, and leaves no session', async () => {
    const world = await sessionWorld();
    await opened(world, { regions: [section(world.chapter, '_two')] }, OTHER_REQUEST);
    const result = await world.open.execute(REQUEST, opening(world, { regions: [lines(world.chapter, 1, 1), lines(world.chapter, 9, 9)] }));
    const error = errorOf(result);
    if (!(error instanceof RegionClaimedError)) throw new Error('not refused as claimed');
    expect(error.index).toBe(1);
    expect(error.heldBy).toEqual({ agentName: 'Writer', onBehalfOf: 'Ann', until: new Date(NOW.getTime() + 5 * MINUTE) });
    expect(await world.sessions.renewOpen(GRANT, world.clock.now())).toEqual([]);
    expect(world.collaboration.sessions()).toHaveLength(1);
  });

  it('gives a region two agents want at once to one of them', async () => {
    const world = await sessionWorld();
    const regions = [section(world.chapter, '_one')];
    const results = await Promise.all([world.open.execute(REQUEST, opening(world, { regions })), world.open.execute(OTHER_REQUEST, opening(world, { regions }))]);
    expect(results.filter(({ success }) => success)).toHaveLength(1);
  });

  it.each([
    ['a section that is not there', (world: SessionWorld) => ({ regions: [section(world.chapter, '_gone')] })],
    ['lines past the end', (world: SessionWorld) => ({ regions: [lines(world.chapter, 9, 90)] })],
    ['a region in a file it does not name', () => ({ regions: [lines(MISSING, 1, 1)] })],
    ['no file', () => ({ fileNodeIds: [], regions: [] })],
    ['a file twice', (world: SessionWorld) => ({ fileNodeIds: [world.chapter, world.chapter] })],
    ['more than twenty regions', (world: SessionWorld) => ({ regions: Array.from({ length: 21 }, () => lines(world.chapter, 1, 1)) })],
    ['more than ten files', (world: SessionWorld) => ({ fileNodeIds: Array.from({ length: 11 }, () => world.chapter) })],
  ])('refuses %s', async (_case, change) => {
    const world = await sessionWorld();
    const result = await world.open.execute(REQUEST, opening(world, change(world)));
    expect(errorOf(result)).toBeInstanceOf(ValidationError);
    expect(world.collaboration.sessions()).toEqual([]);
  });

  it('refuses a file that is no text', async () => {
    const world = await sessionWorld();
    const logo = await world.binaryFile(PROJECT, 'logo.png', Buffer.from('x'), 700);
    expect(errorOf(await world.open.execute(REQUEST, opening(world, { fileNodeIds: [logo] })))).toBeInstanceOf(ValidationError);
  });

  it.each([
    ['a missing file', async () => ({ fileNodeIds: [MISSING] })],
    ['a file of another project', async (world: SessionWorld) => ({ fileNodeIds: [await world.textFile(OTHER_PROJECT, 'a.adoc', 'A', 600)] })],
    ['a file outside its paths', async (world: SessionWorld) => ({ fileNodeIds: [world.chapter, await world.textFile(PROJECT, 'private/a.adoc', 'A', 600)] })],
    ['a project it was not given', async (world: SessionWorld) => ({ projectId: UNGRANTED_PROJECT, fileNodeIds: [await world.textFile(UNGRANTED_PROJECT, 'a.adoc', 'A', 600)] })],
  ])('answers the same for %s', async (_case, change) => {
    const world = await sessionWorld({ grant: { pathPatterns: ['chapters/**'] } });
    const result = await world.open.execute(REQUEST, opening(world, await change(world)));
    expect(reasonOf(result)).toBe('not_in_grant');
  });

  it('needs the scope to read files', async () => {
    const world = await sessionWorld({ grant: { scopes: ['projects:read'] } });
    expect(reasonOf(await world.open.execute(REQUEST, opening(world)))).toBe('scope');
  });

  describe('claiming regions', () => {
    const READER = { grant: { scopes: ['projects:read', 'files:read'] as const } };

    it('is refused to an agent that may neither edit nor suggest, which leaves no session', async () => {
      const world = await sessionWorld(READER);
      const result = await world.open.execute(REQUEST, opening(world, { regions: [section(world.chapter, '_two')] }));
      expect(reasonOf(result)).toBe('scope');
      expect(world.collaboration.sessions()).toEqual([]);
      const recorded = await world.audit.findAll();
      expect(recorded.filter(({ action }) => action === AUDIT_AUTHZ_DENIED)).toHaveLength(1);
    });

    it('is refused when the project or the role leaves the agent only reading', async () => {
      const viewer = await sessionWorld({ role: 'viewer' });
      expect(reasonOf(await viewer.open.execute(REQUEST, opening(viewer, { regions: [section(viewer.chapter, '_two')] })))).toBe('role');
      const editsOff = await sessionWorld({ grant: { scopes: ['files:read', 'files:write'] } });
      expect(reasonOf(await editsOff.open.execute(REQUEST, opening(editsOff, { regions: [section(editsOff.chapter, '_two')] })))).toBe('scope');
    });

    it('needs only one of the two rights, and records no refusal for the other', async () => {
      const world = await sessionWorld({ grant: { scopes: ['files:read', 'review:write'] } });
      await opened(world, { regions: [section(world.chapter, '_two')] });
      const recorded = await world.audit.findAll();
      expect(recorded.filter(({ action }) => action === AUDIT_AUTHZ_DENIED)).toEqual([]);
    });

    it('leaves a session without regions to every agent that may read', async () => {
      const world = await sessionWorld(READER);
      await opened(world);
      expect(world.collaboration.sessions()).toHaveLength(1);
    });

    it('is refused to a session that goes on after its agent lost both rights', async () => {
      const world = await sessionWorld();
      const sessionId = await opened(world);
      await world.grants.change(GRANT, (stored) => stored.changeAccess({ scopes: ['files:read'] }, world.clock.now()));
      const change = { projectId: PROJECT, sessionId, activity: null };
      expect(reasonOf(await world.update.execute(REQUEST, { ...change, regions: [section(world.chapter, '_two')] }))).toBe('scope');
      expect(await world.update.execute(REQUEST, { ...change, regions: [] })).toMatchObject({ success: true });
    });

    it('ends for an agent that lost both rights as soon as its session changes', async () => {
      const world = await sessionWorld();
      const sessionId = await opened(world, { regions: [section(world.chapter, '_two')] });
      await world.grants.change(GRANT, (stored) => stored.changeAccess({ scopes: ['files:read'] }, world.clock.now()));
      await world.update.execute(REQUEST, { projectId: PROJECT, sessionId, regions: null, activity: 'READING' });
      expect(await claimsShown(world)).toEqual([{ activity: 'READING', lines: [] }]);
    });
  });

  it('keeps an agent to five open sessions', async () => {
    const world = await sessionWorld();
    for (let open = 0; open < 5; open += 1) await opened(world);
    expect(reasonOf(await world.open.execute(REQUEST, opening(world)))).toBe('limit');
    expect(world.collaboration.sessions()).toHaveLength(5);
  });

  it('opens nothing when the live side cannot show it', async () => {
    const world = await sessionWorld();
    const show = world.collaboration.updateAgentPresence.bind(world.collaboration);
    world.collaboration.updateAgentPresence = (request) => {
      if (request.upsert !== null) world.collaboration.failNext('unavailable');
      return show(request);
    };
    expect(errorOf(await world.open.execute(REQUEST, opening(world)))).toBeInstanceOf(CollaborativeDocumentUnavailableError);
    expect(await world.sessions.renewOpen(GRANT, world.clock.now())).toEqual([]);
  });

  it('shows nobody when the access ends while the session opens', async () => {
    const world = await sessionWorld();
    const show = world.collaboration.updateAgentPresence.bind(world.collaboration);
    world.collaboration.updateAgentPresence = async (request) => {
      const answer = await show(request);
      if (request.upsert !== null) await world.grants.change(GRANT, (stored) => stored.pause('USER', world.clock.now()));
      return answer;
    };
    expect(reasonOf(await world.open.execute(REQUEST, opening(world)))).toBe('grant_state');
    expect(world.collaboration.sessions()).toEqual([]);
    expect(await world.sessions.renewOpen(GRANT, world.clock.now())).toEqual([]);
  });

  it('shows nobody when the session is closed while it opens', async () => {
    const world = await sessionWorld();
    const show = world.collaboration.updateAgentPresence.bind(world.collaboration);
    world.collaboration.updateAgentPresence = async (request) => {
      if (request.upsert !== null) await world.sessions.closeAll({ kind: 'grant', grantId: GRANT }, world.clock.now());
      return show(request);
    };
    expect(reasonOf(await world.open.execute(REQUEST, opening(world)))).toBe('not_in_grant');
    expect(world.collaboration.sessions()).toEqual([]);
  });

  it('refuses another agent’s edit in a claimed region with its holder, and lets the claiming one edit', async () => {
    const world = await sessionWorld({ policy: { mode: 'ALLOWED', allowDirectEdits: true, allowNewFiles: true, allowGitCommits: false, allowPushRequests: false, deleteMove: 'NEVER' }, gitConnected: true });
    await opened(world, { regions: [section(world.chapter, '_two')] });
    const edit = (grantId: typeof GRANT) =>
      world.collaboration.applyAnchoredEdits({
        document: world.chapterText,
        baseVersion: NOW.getTime(),
        mode: 'atomic',
        deletionThreshold: null,
        hold: false,
        approved: false,
        attribution: { userId: USER, grantId, agentName: 'Writer' },
        edits: [{ anchor: { kind: 'lines', from: 9, to: 9 }, expected: 'Second text.', replacement: 'New.' }],
        deadline: new Date(NOW.getTime() + 1000),
      });
    expect(await edit(OTHER_GRANT)).toMatchObject({ success: true, value: { outcomes: [{ status: 'claimed' }] } });
    expect(await edit(GRANT)).toMatchObject({ success: true, value: { outcomes: [{ status: 'applied' }] } });
  });
});

describe('UpdateEditSession', () => {
  it('claims other regions in place of those it had, and says what the agent does now', async () => {
    const world = await sessionWorld();
    const id = await opened(world, { regions: [section(world.chapter, '_one')] });
    world.clock.advance(MINUTE);
    const result = await world.update.execute(REQUEST, { projectId: PROJECT, sessionId: id, regions: [section(world.chapter, '_two')], activity: 'PROPOSING' });
    expect(result).toMatchObject({ success: true, value: { id } });
    expect(await claimsShown(world)).toEqual([{ activity: 'PROPOSING', lines: [{ from: 7, to: 9 }] }]);
    const recorded = await world.audit.findAll();
    expect(recorded.at(-1)).toMatchObject({ action: AUDIT_AGENT_EDIT_SESSION_CHANGED, metadata: { regions: 1, activity: 'PROPOSING' } });
  });

  it('keeps its claims when only the activity changes, and gives them up for an empty list', async () => {
    const world = await sessionWorld();
    const id = await opened(world, { regions: [section(world.chapter, '_one')] });
    await world.update.execute(REQUEST, { projectId: PROJECT, sessionId: id, regions: null, activity: 'READING' });
    expect(await claimsShown(world)).toEqual([{ activity: 'READING', lines: [{ from: 3, to: 6 }] }]);
    await world.update.execute(REQUEST, { projectId: PROJECT, sessionId: id, regions: [], activity: null });
    expect(await claimsShown(world)).toEqual([{ activity: 'READING', lines: [] }]);
  });

  it('is as it was when another agent holds the region', async () => {
    const world = await sessionWorld();
    await opened(world, { regions: [section(world.chapter, '_two')] }, OTHER_REQUEST);
    const id = await opened(world, { regions: [section(world.chapter, '_one')] });
    const result = await world.update.execute(REQUEST, { projectId: PROJECT, sessionId: id, regions: [section(world.chapter, '_two')], activity: 'PROPOSING' });
    expect(errorOf(result)).toBeInstanceOf(RegionClaimedError);
    expect(await claimsShown(world)).toContainEqual({ activity: 'EDITING', lines: [{ from: 3, to: 6 }] });
    expect(await world.sessions.findOpen(GRANT, id, world.clock.now())).toMatchObject({ activity: 'EDITING' });
  });

  it('knows neither another agent’s session nor one that ended nor one of another project', async () => {
    const world = await sessionWorld();
    const theirs = await opened(world, {}, OTHER_REQUEST);
    const own = await opened(world);
    const change = { projectId: PROJECT, regions: null, activity: 'READING' } as const;
    expect(reasonOf(await world.update.execute(REQUEST, { ...change, sessionId: theirs }))).toBe('not_in_grant');
    expect(reasonOf(await world.update.execute(REQUEST, { ...change, projectId: OTHER_PROJECT, sessionId: own }))).toBe('not_in_grant');
    world.clock.advance(10 * MINUTE);
    expect(reasonOf(await world.update.execute(REQUEST, { ...change, sessionId: own }))).toBe('not_in_grant');
  });

  it('refuses an unknown activity and a request that changes nothing', async () => {
    const world = await sessionWorld();
    const sessionId = await opened(world);
    expect(errorOf(await world.update.execute(REQUEST, { projectId: PROJECT, sessionId, regions: null, activity: 'SLEEPING' }))).toBeInstanceOf(ValidationError);
    expect(errorOf(await world.update.execute(REQUEST, { projectId: PROJECT, sessionId, regions: null, activity: null }))).toBeInstanceOf(ValidationError);
  });

  it('does not bring back a session closed while it changed', async () => {
    const world = await sessionWorld();
    const sessionId = await opened(world);
    const show = world.collaboration.updateAgentPresence.bind(world.collaboration);
    world.collaboration.updateAgentPresence = async (request) => {
      if (request.upsert !== null) await world.sessions.closeAll({ kind: 'grant', grantId: GRANT }, world.clock.now());
      return show(request);
    };
    expect(reasonOf(await world.update.execute(REQUEST, { projectId: PROJECT, sessionId, regions: null, activity: 'READING' }))).toBe('not_in_grant');
    expect(world.collaboration.sessions()).toEqual([]);
  });
});

describe('CloseEditSession', () => {
  it('takes the agent out of the editor and frees its regions', async () => {
    const world = await sessionWorld();
    const id = await opened(world, { regions: [section(world.chapter, '_two')] });
    expect(await world.close.execute(REQUEST, { projectId: PROJECT, sessionId: id })).toMatchObject({ success: true });
    expect(world.collaboration.sessions()).toEqual([]);
    expect(await world.sessions.findOpen(GRANT, id, world.clock.now())).toBeNull();
    const recorded = await world.audit.findAll();
    expect(recorded.some(({ action }) => action === AUDIT_AGENT_EDIT_SESSION_CLOSED)).toBe(true);
    await opened(world, { regions: [section(world.chapter, '_two')] }, OTHER_REQUEST);
    expect(reasonOf(await world.close.execute(REQUEST, { projectId: PROJECT, sessionId: id }))).toBe('not_in_grant');
  });

  it('stays open when the live side cannot be told, so the agent can close it again', async () => {
    const world = await sessionWorld();
    const id = await opened(world);
    world.collaboration.failNext('unavailable');
    expect(errorOf(await world.close.execute(REQUEST, { projectId: PROJECT, sessionId: id }))).toBeInstanceOf(CollaborativeDocumentUnavailableError);
    expect(await world.sessions.findOpen(GRANT, id, world.clock.now())).not.toBeNull();
  });

  it('refuses another agent’s session and an agent without access', async () => {
    const world = await sessionWorld();
    const id = await opened(world);
    expect(reasonOf(await world.close.execute(OTHER_REQUEST, { projectId: PROJECT, sessionId: id }))).toBe('not_in_grant');
    await world.grants.change(GRANT, (stored) => stored.pause('USER', world.clock.now()));
    expect(reasonOf(await world.close.execute(REQUEST, { projectId: PROJECT, sessionId: id }))).toBe('grant_state');
    expect(world.collaboration.sessions()).toHaveLength(1);
  });
});
