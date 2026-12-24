import { AgentRefusedError, FileGoneError, FileNodeId, ReadAgentFileUseCase, StaleVersionError, ValidationError } from '../../../src';
import type { RevisionAuthor } from '../../../src';
import { AUDIT_AGENT_READ } from '../../../src/audit-actions';
import { GRANT, NOW, OTHER_PROJECT, PROJECT, USER } from './agent-read-world';
import { COLLEAGUE, OTHER_GRANT, OTHER_REQUEST, REQUEST, sessionWorld, type SessionWorld } from './agent-session-world';

const HUMAN: RevisionAuthor = { kind: 'user', userId: COLLEAGUE, grantId: null };
const MISSING = FileNodeId.create('550e8400-e29b-41d4-a716-446655440999');
const READ = NOW.getTime();

/** Changes a word of the chapter, one minute later. */
function retype(world: SessionWorld, word: string, by: RevisionAuthor = HUMAN): number {
  world.clock.advance(60_000);
  const at = (world.collaboration.contentOf(world.chapterText) ?? '').indexOf(word);
  return world.collaboration.type(world.chapterText, by, [{ from: at, to: at + word.length, insert: `${word}!` }]);
}

/** Opens a session on the chapter. */
async function openSession(world: SessionWorld, request = REQUEST): Promise<void> {
  const place = { kind: 'section', id: '_two' } as const;
  const result = await world.open.execute(request, {
    projectId: PROJECT,
    fileNodeIds: [world.chapter],
    regions: [{ fileNodeId: world.chapter, place }],
    activity: 'EDITING',
  });
  if (!result.success) throw result.error;
}

const errorOf = (result: { success: boolean; error?: unknown }): unknown => (result.success ? null : result.error);
const reasonOf = (result: { success: boolean; error?: unknown }): unknown => {
  const error = errorOf(result);
  return error instanceof AgentRefusedError ? error.refusal.reason : error;
};

describe('ReadFileChanges', () => {
  it('lists what others changed since a version, by name, with the text there now, and records the read', async () => {
    const world = await sessionWorld();
    retype(world, 'First');
    const version = retype(world, 'Second', { kind: 'agent', userId: USER, grantId: GRANT });
    const result = await world.changes.execute(REQUEST, { projectId: PROJECT, fileNodeId: world.chapter, since: READ });
    expect(result).toEqual({
      success: true,
      value: {
        from: READ,
        to: version,
        changes: [{ by: { displayName: 'Bo', kind: 'person' }, at: new Date(READ + 60_000), lines: { from: 5, to: 5 }, text: { untrusted: true, text: 'First! text.' } }],
      },
    });
    const recorded = await world.audit.findAll();
    expect(recorded.at(-1)).toMatchObject({ action: AUDIT_AGENT_READ, metadata: { operation: 'changes', path: 'chapters/one.adoc' } });
  });

  it('counts as having seen the file, so the notice of those changes stops', async () => {
    const world = await sessionWorld();
    await openSession(world);
    retype(world, 'First');
    expect(await world.report.execute(REQUEST)).toMatchObject({ files: 1 });
    await world.changes.execute(REQUEST, { projectId: PROJECT, fileNodeId: world.chapter, since: READ });
    expect(await world.report.execute(REQUEST)).toMatchObject({ files: 0 });
  });

  it('tells an agent to read the file again when the version is older than what is remembered', async () => {
    const world = await sessionWorld();
    const version = retype(world, 'First');
    world.collaboration.forgetJournal(world.chapterText);
    const error = errorOf(await world.changes.execute(REQUEST, { projectId: PROJECT, fileNodeId: world.chapter, since: READ }));
    expect(error).toBeInstanceOf(StaleVersionError);
    expect(error).toMatchObject({ currentVersion: version });
  });

  it('refuses a version the file has not reached, a file without text, and more text than one read returns', async () => {
    const world = await sessionWorld();
    const ask = { projectId: PROJECT, fileNodeId: world.chapter, since: READ };
    expect(errorOf(await world.changes.execute(REQUEST, { ...ask, since: READ + 1 }))).toBeInstanceOf(ValidationError);
    const logo = await world.binaryFile(PROJECT, 'logo.png', Buffer.from('x'), 700);
    expect(errorOf(await world.changes.execute(REQUEST, { ...ask, fileNodeId: logo }))).toBeInstanceOf(ValidationError);
    await world.settings.setDefaults({ readMaxBytes: 1024 });
    world.clock.advance(1000);
    world.collaboration.type(world.chapterText, HUMAN, [{ from: 0, to: 0, insert: 'x'.repeat(2000) }]);
    expect(reasonOf(await world.changes.execute(REQUEST, ask))).toBe('limit');
  });
});

describe('ListFilePresence', () => {
  it('names the people and agents in a file and where they are, without ids', async () => {
    const world = await sessionWorld();
    await openSession(world, OTHER_REQUEST);
    world.collaboration.openFor(world.chapter, [{ userId: COLLEAGUE, line: 5 }, { userId: USER, line: null }]);
    const result = await world.presence.execute(REQUEST, { projectId: PROJECT, fileNodeId: world.chapter });
    expect(result).toEqual({
      success: true,
      value: {
        people: [{ displayName: 'Bo', line: 5 }, { displayName: 'Ann', line: null }],
        agents: [{ agentName: 'Writer', onBehalfOf: 'Ann', activity: 'EDITING', claims: [{ lines: { from: 7, to: 9 }, until: new Date(READ + 300_000) }] }],
      },
    });
    expect(JSON.stringify(result)).not.toContain(OTHER_GRANT.value);
    const recorded = await world.audit.findAll();
    expect(recorded.at(-1)).toMatchObject({ action: AUDIT_AGENT_READ, metadata: { operation: 'presence' } });
  });

  it('says so when the live side does not answer', async () => {
    const world = await sessionWorld();
    world.collaboration.failNext('unavailable');
    const result = await world.presence.execute(REQUEST, { projectId: PROJECT, fileNodeId: world.chapter });
    expect(result.success).toBe(false);
  });
});

describe.each(['changes', 'presence'] as const)('a file an agent asks the %s of', (what) => {
  const ask = (world: SessionWorld, fileNodeId: FileNodeId) => world[what].execute(REQUEST, { projectId: PROJECT, fileNodeId, since: READ });

  it('is not found when it is missing, outside the paths or of another project', async () => {
    const world = await sessionWorld({ grant: { pathPatterns: ['notes/**'] } });
    const foreign = await world.textFile(OTHER_PROJECT, 'notes/a.adoc', 'A', 600);
    for (const file of [MISSING, world.chapter, foreign]) expect(reasonOf(await ask(world, file))).toBe('not_in_grant');
  });

  it('is gone, for an agent that works on it, once deleted', async () => {
    const world = await sessionWorld();
    await openSession(world);
    await world.fileNodes.delete(world.chapter);
    expect(errorOf(await ask(world, world.chapter))).toBeInstanceOf(FileGoneError);
  });

  it('needs the scope to read files', async () => {
    const world = await sessionWorld({ grant: { scopes: ['projects:read'] } });
    expect(reasonOf(await ask(world, world.chapter))).toBe('scope');
  });
});

describe('reading a file', () => {
  it('counts as having seen it when all of it was read, and not when some lines were', async () => {
    const world = await sessionWorld();
    await openSession(world);
    retype(world, 'First');
    const read = new ReadAgentFileUseCase(world.edits);
    await read.execute(REQUEST, { projectId: PROJECT, fileNodeId: world.chapter, lines: { from: 1, to: 5 } });
    expect(await world.report.execute(REQUEST)).toMatchObject({ files: 1 });
    await read.execute(REQUEST, { projectId: PROJECT, fileNodeId: world.chapter });
    expect(await world.report.execute(REQUEST)).toMatchObject({ files: 0 });
  });

  it('tags a read with its lines, and answers unchanged only to the tag of the same lines', async () => {
    const world = await sessionWorld();
    const read = new ReadAgentFileUseCase(world.edits);
    const part = await read.execute(REQUEST, { projectId: PROJECT, fileNodeId: world.chapter, lines: { from: 1, to: 5 } });
    if (!part.success || part.value.kind !== 'text') throw new Error('expected text');
    const { version, tag } = part.value;
    expect(tag).toBe(`${version};lines=1-5`);
    expect(part.value.unchanged).toBe(false);
    const whole = await read.execute(REQUEST, { projectId: PROJECT, fileNodeId: world.chapter, held: [tag] });
    expect(whole.success && whole.value.kind === 'text' && [whole.value.tag, whole.value.unchanged]).toEqual([`${version}`, false]);
    const again = await read.execute(REQUEST, { projectId: PROJECT, fileNodeId: world.chapter, lines: { from: 1, to: 5 }, held: [tag] });
    expect(again.success && again.value.kind === 'text' && again.value.unchanged).toBe(true);
    const other = await read.execute(REQUEST, { projectId: PROJECT, fileNodeId: world.chapter, lines: { from: 2, to: 5 }, held: [tag] });
    expect(other.success && other.value.kind === 'text' && other.value.unchanged).toBe(false);
  });

  it('never counts a whole read answered unchanged as having seen the file', async () => {
    const world = await sessionWorld();
    await openSession(world);
    const version = retype(world, 'First');
    const read = new ReadAgentFileUseCase(world.edits);
    const held = await read.execute(REQUEST, { projectId: PROJECT, fileNodeId: world.chapter, held: [`${version}`] });
    expect(held.success && held.value.kind === 'text' && held.value.unchanged).toBe(true);
    expect(await world.report.execute(REQUEST)).toMatchObject({ files: 1 });
  });
});
