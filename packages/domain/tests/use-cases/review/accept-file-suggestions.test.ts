import { createHash } from 'node:crypto';
import { AcceptSuggestionsUseCase, FilePath, GitOperationInProgressError, StagedAssetId } from '../../../src';
import type { ReviewComment, SuggestionDetails } from '../../../src';
import { AUDIT_AGENT_SUGGESTION_ACCEPTED, AUDIT_AGENT_SUGGESTION_OUTDATED, AUDIT_FILE_CREATED, AUDIT_FILE_REPLACED, AUDIT_FILE_UPLOADED } from '../../../src/audit-actions';
import { GRANT, PROJECT, USER } from '../agent/agent-read-world';
import { asSeen, decisionWorld, EDITOR, type DecisionWorld } from './decision-world';
import { makeFileSuggestion } from './suggestion-factory';

const PNG = Buffer.from('new picture');
const OLD = Buffer.from('old picture');

/** The digest a binary file's bytes have. */
function digestOf(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

async function setUp() {
  const world = await decisionWorld();
  const cover = await world.binaryFile(PROJECT, 'cover.png', OLD, 520, digestOf(OLD));
  return { ...world, cover, useCase: new AcceptSuggestionsUseCase(world.decide) };
}

type World = Awaited<ReturnType<typeof setUp>>;

/** Stores an agent's open suggestion about a whole file. */
async function suggestFile(
  world: DecisionWorld,
  operation: 'CREATE_FILE' | 'ADD_BINARY' | 'REPLACE_BINARY',
  details: Partial<Omit<SuggestionDetails, 'operation'>>,
): Promise<ReviewComment> {
  const suggestion = makeFileSuggestion({ projectId: PROJECT, operation, authorId: USER, grantId: GRANT, ...details });
  await world.reviews.create(suggestion);
  return suggestion;
}

/** Stores a suggestion to add a staged image at a path. */
async function suggestImage(world: World, path: string, bytes = PNG): Promise<ReviewComment> {
  const staged = await world.stage('image/png', bytes);
  return suggestFile(world, 'ADD_BINARY', { targetPath: path, assetId: staged.value });
}

/** Stores a suggestion to replace the cover with staged bytes, made against the given digest. */
async function suggestCover(world: World, baseAssetSha256 = digestOf(OLD)): Promise<ReviewComment> {
  const staged = await world.stage('image/png', PNG);
  return suggestFile(world, 'REPLACE_BINARY', { targetFileNodeId: world.cover, assetId: staged.value, baseAssetSha256 });
}

/** Lists what the audit log recorded, in order. */
async function auditedActions(world: World): Promise<string[]> {
  const entries = await world.audit.findAll();
  return entries.map(({ action }) => action);
}

/** Reads what the project stores at a path. */
function stored(world: World, path: string): Promise<Buffer | null> {
  return world.fileStore.read(PROJECT, FilePath.create(`/${path}`));
}

describe('AcceptSuggestionsUseCase, for suggestions about whole files', () => {
  it('creates a suggested text file through the people’s creation, in the name of the person who accepted', async () => {
    const world = await setUp();
    const suggestion = await suggestFile(world, 'CREATE_FILE', { targetPath: 'appendix.adoc', text: '= Appendix\n' });

    const result = await world.useCase.execute({ actorId: EDITOR, projectId: PROJECT, items: asSeen(suggestion) });

    if (!result.success) throw result.error;
    expect(result.value).toMatchObject({ accepted: [], outdated: [], skipped: [] });
    expect(result.value.acceptedFiles).toEqual([{ id: suggestion.id, fileNodeId: expect.anything(), path: 'appendix.adoc' }]);
    const created = await stored(world, 'appendix.adoc');
    expect(created?.toString('utf8')).toBe('= Appendix\n');
    expect(await world.documents.findByFileNodeId(result.value.acceptedFiles[0].fileNodeId)).not.toBeNull();
    expect(await world.reviews.findSuggestions(PROJECT, [suggestion.id])).toEqual([]);
    const audits = await world.audit.findAll();
    expect(audits.map(({ action, userId }) => [action, userId?.value])).toEqual([
      [AUDIT_FILE_CREATED, EDITOR.value],
      [AUDIT_AGENT_SUGGESTION_ACCEPTED, EDITOR.value],
    ]);
  });

  it('uploads a suggested binary file from its staged bytes, which are let go once they are in the project', async () => {
    const world = await setUp();
    const suggestion = await suggestImage(world, 'diagram.png');
    const assetId = StagedAssetId.create(suggestion.suggestion?.assetId ?? '');

    const result = await world.useCase.execute({ actorId: EDITOR, projectId: PROJECT, items: asSeen(suggestion) });

    if (!result.success) throw result.error;
    expect(result.value.acceptedFiles.map(({ path }) => path)).toEqual(['diagram.png']);
    expect(await stored(world, 'diagram.png')).toEqual(PNG);
    expect(await world.stagedAssets.findById(PROJECT, assetId)).toBeNull();
    expect(world.stagedStore.files.size).toBe(0);
    expect(await auditedActions(world)).toEqual([AUDIT_FILE_UPLOADED, AUDIT_AGENT_SUGGESTION_ACCEPTED]);
  });

  it('replaces a binary file whose bytes are still those the agent read', async () => {
    const world = await setUp();
    const suggestion = await suggestCover(world);

    const result = await world.useCase.execute({ actorId: EDITOR, projectId: PROJECT, items: asSeen(suggestion) });

    if (!result.success) throw result.error;
    expect(result.value.acceptedFiles).toEqual([{ id: suggestion.id, fileNodeId: world.cover, path: 'cover.png' }]);
    expect(await stored(world, 'cover.png')).toEqual(PNG);
    expect(await auditedActions(world)).toEqual([AUDIT_FILE_REPLACED, AUDIT_AGENT_SUGGESTION_ACCEPTED]);
  });

  it('tells everyone with the project open that the accepted files are there, and nothing of one that did not fit', async () => {
    const world = await setUp();
    const added = await suggestImage(world, 'diagram.png');
    const taken = await suggestFile(world, 'CREATE_FILE', { targetPath: 'cover.png', text: 'Text.\n' });
    const replaced = await suggestCover(world);

    const result = await world.useCase.execute({ actorId: EDITOR, projectId: PROJECT, items: asSeen(added, taken, replaced) });

    if (!result.success) throw result.error;
    const announced = world.events.published.flatMap(({ event }) => (event.type === 'agent-file-changed' ? [event] : []));
    expect(announced).toEqual([
      { type: 'agent-file-changed', change: 'created', fileNodeId: result.value.acceptedFiles[0].fileNodeId.value, grantId: GRANT.value, approved: true },
      { type: 'agent-file-changed', change: 'replaced', fileNodeId: world.cover.value, grantId: GRANT.value, approved: true },
    ]);
  });

  it.each<[string, (world: World) => Promise<ReviewComment>]>([
    ['a replacement made against other bytes than the file has now', (world) => suggestCover(world, 'f'.repeat(64))],
    ['a new file whose path is taken by now', (world) => suggestFile(world, 'CREATE_FILE', { targetPath: 'cover.png', text: 'Text.\n' })],
    ['a new file whose folder is gone', (world) => suggestFile(world, 'CREATE_FILE', { targetPath: 'gone/appendix.adoc', text: 'Text.\n' })],
    [
      'a new binary file whose staged bytes the upload checks refuse now',
      async (world) => {
        world.sniffer.refuseBytes(PNG.toString('utf8'));
        return suggestImage(world, 'diagram.png');
      },
    ],
    [
      'a binary file whose staged bytes are gone',
      async (world) => {
        const suggestion = await suggestImage(world, 'diagram.png');
        await world.stagedAssets.delete(StagedAssetId.create(suggestion.suggestion?.assetId ?? ''));
        return suggestion;
      },
    ],
  ])('writes nothing and marks outdated %s', async (_case, make) => {
    const world = await setUp();
    const suggestion = await make(world);
    const before = await world.fileNodes.findByProjectId(PROJECT);

    const result = await world.useCase.execute({ actorId: EDITOR, projectId: PROJECT, items: asSeen(suggestion) });

    if (!result.success) throw result.error;
    expect(result.value).toMatchObject({ accepted: [], acceptedFiles: [], outdated: [{ id: suggestion.id, current: null }] });
    expect(await world.fileNodes.findByProjectId(PROJECT)).toHaveLength(before.length);
    expect(await stored(world, 'cover.png')).toEqual(OLD);
    const [kept] = await world.reviews.findSuggestions(PROJECT, [suggestion.id]);
    expect(kept.outcome).toBe('OUTDATED');
    expect(await auditedActions(world)).toEqual([AUDIT_AGENT_SUGGESTION_OUTDATED]);
  });

  it('accepts text changes and whole files in one go', async () => {
    const world = await setUp();
    const file = await world.textFile(PROJECT, 'one.adoc', 'The old text.', 500);
    const text = await world.suggest(file, 'old', 'new');
    const image = await suggestImage(world, 'diagram.png');

    const result = await world.useCase.execute({ actorId: EDITOR, projectId: PROJECT, items: asSeen(text, image) });

    if (!result.success) throw result.error;
    expect(result.value.accepted.map(({ id }) => id)).toEqual([text.id]);
    expect(result.value.acceptedFiles.map(({ id }) => id)).toEqual([image.id]);
    expect(await world.text(file)).toBe('The new text.');
  });

  it('claims a file only when its turn comes, so one that waits for others is still open', async () => {
    const world = await setUp();
    const first = await suggestFile(world, 'CREATE_FILE', { targetPath: 'first.adoc', text: 'first\n' });
    const second = await suggestFile(world, 'CREATE_FILE', { targetPath: 'second.adoc', text: 'second\n' });
    const { createExclusive } = world.fileStore;
    const meanwhile: unknown[] = [];
    jest.spyOn(world.fileStore, 'createExclusive').mockImplementationOnce(async (projectId, path, content) => {
      const [waiting] = await world.reviews.findSuggestions(PROJECT, [second.id]);
      meanwhile.push(waiting.outcome);
      return createExclusive.call(world.fileStore, projectId, path, content);
    });

    const result = await world.useCase.execute({ actorId: EDITOR, projectId: PROJECT, items: asSeen(first, second) });

    expect(meanwhile).toEqual(['OPEN']);
    expect(result).toMatchObject({ success: true, value: { acceptedFiles: [{ path: 'first.adoc' }, { path: 'second.adoc' }] } });
  });

  it('settles the files written before and after one whose storage fails', async () => {
    const world = await setUp();
    const files = [];
    for (const name of ['first', 'second', 'third']) {
      files.push(await suggestFile(world, 'CREATE_FILE', { targetPath: `${name}.adoc`, text: `${name}\n` }));
    }
    const { createExclusive } = world.fileStore;
    jest.spyOn(world.fileStore, 'createExclusive').mockImplementation(async (projectId, path, content) => {
      if (path.value === '/second.adoc') throw new Error('disk full');
      return createExclusive.call(world.fileStore, projectId, path, content);
    });

    const result = await world.useCase.execute({ actorId: EDITOR, projectId: PROJECT, items: asSeen(...files) });

    if (!result.success) throw result.error;
    expect(result.value.acceptedFiles.map(({ path }) => path)).toEqual(['first.adoc', 'third.adoc']);
    expect(result.value.outdated).toEqual([{ id: files[1].id, current: null }]);
    const actions = await auditedActions(world);
    expect(actions.filter((action) => action === AUDIT_AGENT_SUGGESTION_ACCEPTED)).toHaveLength(2);
    expect(actions.filter((action) => action === AUDIT_AGENT_SUGGESTION_OUTDATED)).toHaveLength(1);
    const [kept] = await world.reviews.findSuggestions(PROJECT, [files[1].id]);
    expect(kept.outcome).toBe('OUTDATED');
  });

  it('lets one of two people who accept the same file at once create it', async () => {
    const world = await setUp();
    const suggestion = await suggestFile(world, 'CREATE_FILE', { targetPath: 'appendix.adoc', text: 'Text.\n' });
    const items = asSeen(suggestion);

    const results = await Promise.all([EDITOR, USER].map((actorId) => world.useCase.execute({ actorId, projectId: PROJECT, items })));

    expect(results.map((result) => (result.success ? result.value.acceptedFiles.length : -1)).toSorted()).toEqual([0, 1]);
  });

  it('writes nothing while git changes the files', async () => {
    const world = await setUp();
    const suggestion = await suggestImage(world, 'diagram.png');
    await world.gitOperations.begin({ projectId: PROJECT, kind: 'PULL', triggeredByUserId: USER });

    const result = await world.useCase.execute({ actorId: EDITOR, projectId: PROJECT, items: asSeen(suggestion) });

    expect(result.success ? null : result.error).toBeInstanceOf(GitOperationInProgressError);
    expect(await stored(world, 'diagram.png')).toBeNull();
  });
});
