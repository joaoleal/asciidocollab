import { createHash, randomUUID } from 'node:crypto';
import { AgentGrantId, BinaryVersionMismatchError, CreateProposalUseCase, FileConflictError, FileNodeId, StagedAsset, StagedAssetId } from '../../../src';
import type { CreateProposalInput, ProposalChange, ProposedFileChange } from '../../../src';
import { GRANT, NOW, OTHER_PROJECT, PROJECT, USER, uuid } from './agent-read-world';
import { reviewWorld, type ReviewWorld } from './agent-review-world';

const REQUEST = { principal: { grantId: GRANT } };
const OTHER_GRANT = '550e8400-e29b-41d4-a716-446655440032';
const COVER = Buffer.from('old picture');

/** The digest of some bytes, as an agent reads it. */
function digestOf(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

type World = ReviewWorld & { readonly chapter: FileNodeId; readonly cover: FileNodeId; stage(options?: { grantId?: string; projectId?: typeof PROJECT }): Promise<StagedAssetId> };

async function setUp(setup: Parameters<typeof reviewWorld>[0] = {}): Promise<World> {
  const world = await reviewWorld(setup);
  const chapter = await world.textFile(PROJECT, 'chapter.adoc', '= Book\n\nThe old text.\n', 500);
  const cover = await world.binaryFile(PROJECT, 'cover.png', COVER, 520, digestOf(COVER));
  return {
    ...world,
    chapter,
    cover,
    async stage({ grantId = GRANT.value, projectId = PROJECT } = {}) {
      const id = StagedAssetId.create(randomUUID());
      await world.stagedAssets.save(
        StagedAsset.create({
          id, projectId, grantId: AgentGrantId.create(grantId), mimeType: 'image/png', sizeBytes: 3,
          sha256: 'a'.repeat(64), storageKey: id.value, expiresAt: new Date(NOW.getTime() + 86_400_000), createdAt: NOW,
        }),
      );
      return id;
    },
  };
}

function proposal(changes: ProposalChange[], overrides: Partial<CreateProposalInput> = {}): CreateProposalInput {
  return { projectId: PROJECT, title: 'New pictures', rationale: 'The old ones are blurry.', answersThreadId: null, changes, ...overrides };
}

const newFile = (path = 'appendix.adoc', text = '= Appendix\n'): ProposedFileChange => ({ operation: 'CREATE_FILE', path, text, rationale: null });
const addImage = (stagedAssetId: StagedAssetId, path = 'diagram.png'): ProposedFileChange => ({ operation: 'ADD_BINARY', path, stagedAssetId, rationale: 'A clearer diagram.' });
const replaceCover = (world: World, stagedAssetId: StagedAssetId, baseSha256 = digestOf(COVER)): ProposedFileChange => ({
  operation: 'REPLACE_BINARY', fileNodeId: world.cover, stagedAssetId, baseSha256, rationale: null,
});

async function stored(world: ReviewWorld) {
  const keys = await world.reviews.listSuggestionKeys(PROJECT, {});
  return world.reviews.findSuggestions(PROJECT, keys.map(({ id }) => id));
}

describe('CreateProposalUseCase, for whole files', () => {
  it('stores a new text file, a new binary file and a binary replacement as one suggestion each, beside text changes', async () => {
    const world = await setUp();
    const added = await world.stage();
    const replacing = await world.stage();
    const result = await new CreateProposalUseCase(world.review).execute(REQUEST, proposal([
      newFile(),
      { fileNodeId: world.chapter, anchor: { kind: 'lines', from: 3, to: 3 }, expected: 'The old text.', operation: 'REPLACE', text: 'The new text.', rationale: null },
      addImage(added),
      replaceCover(world, replacing),
    ]));

    if (!result.success) throw result.error;
    const files = result.value.suggestions.filter((item) => item.documentId === null);
    expect(files.map((item) => [item.suggestion?.operation, item.anchor, item.body])).toEqual([
      ['CREATE_FILE', null, ''],
      ['ADD_BINARY', null, 'A clearer diagram.'],
      ['REPLACE_BINARY', null, ''],
    ]);
    expect(files.map((item) => item.suggestion)).toMatchObject([
      { targetPath: 'appendix.adoc', text: '= Appendix\n', assetId: null, targetFileNodeId: null, outcome: 'OPEN', grantId: GRANT },
      { targetPath: 'diagram.png', text: null, assetId: added.value, targetFileNodeId: null },
      { targetPath: null, text: null, assetId: replacing.value, targetFileNodeId: world.cover, baseAssetSha256: digestOf(COVER) },
    ]);
    expect(result.value.suggestions).toHaveLength(4);
    expect(await stored(world)).toHaveLength(4);
  });

  it('proposes whole files alone, with no text file to read', async () => {
    const world = await setUp();
    const read = jest.spyOn(world.collaboration, 'readVersioned');
    const result = await new CreateProposalUseCase(world.review).execute(REQUEST, proposal([newFile()]));
    expect(result).toMatchObject({ success: true });
    expect(read).not.toHaveBeenCalled();
  });

  it('refuses a path outside the paths the grant covers, as it refuses a text file there', async () => {
    const world = await setUp({ grant: { pathPatterns: ['chapters/**'] } });
    const result = await new CreateProposalUseCase(world.review).execute(REQUEST, proposal([newFile('chapters/two.adoc'), newFile('notes.adoc')]));
    expect(result).toMatchObject({ success: false, error: { refusal: { reason: 'not_in_grant' } } });
    expect(await stored(world)).toEqual([]);
  });

  it.each<[string, (world: World) => Promise<ProposedFileChange>]>([
    ['a binary file that does not exist', async (world) => ({ ...replaceCover(world, await world.stage()), fileNodeId: FileNodeId.create(uuid(900)) })],
    ['a binary file of another project', async (world) => ({ ...replaceCover(world, await world.stage()), fileNodeId: await world.binaryFile(OTHER_PROJECT, 'other.png', COVER, 530) })],
    ['a staged file that does not exist', async () => addImage(StagedAssetId.create(randomUUID()))],
    ['a staged file of another agent', async (world) => addImage(await world.stage({ grantId: OTHER_GRANT }))],
    ['a staged file of another project', async (world) => addImage(await world.stage({ projectId: OTHER_PROJECT }))],
    ['a folder that does not exist', async () => newFile('missing/appendix.adoc')],
  ])('answers not found for %s', async (_case, make) => {
    const world = await setUp();
    const result = await new CreateProposalUseCase(world.review).execute(REQUEST, proposal([await make(world)]));
    expect(result).toMatchObject({ success: false, error: { refusal: { reason: 'not_in_grant' } } });
    expect(await stored(world)).toEqual([]);
  });

  it('refuses a new file at a path that is taken', async () => {
    const world = await setUp();
    const result = await new CreateProposalUseCase(world.review).execute(REQUEST, proposal([newFile('chapter.adoc')]));
    expect(result.success ? null : result.error).toBeInstanceOf(FileConflictError);
    expect(await stored(world)).toEqual([]);
  });

  it('refuses a replacement made against other bytes than the file has, naming the version it has', async () => {
    const world = await setUp();
    const result = await new CreateProposalUseCase(world.review).execute(REQUEST, proposal([replaceCover(world, await world.stage(), 'f'.repeat(64))]));
    expect(result.success ? null : result.error).toBeInstanceOf(BinaryVersionMismatchError);
    expect(result).toMatchObject({ success: false, error: { currentVersion: `sha256:${digestOf(COVER)}` } });
    expect(await stored(world)).toEqual([]);
  });

  it.each<[string, (world: World) => Promise<ProposalChange[]>]>([
    ['a text file of a format that is uploaded', async () => [newFile('picture.png')]],
    ['a text file a browser runs as a page', async () => [newFile('page.html')]],
    ['a malformed path', async () => [newFile('../outside.adoc')]],
    ['an upload a browser runs as a page', async (world) => [addImage(await world.stage(), 'page.html')]],
    ['a text over 256 KiB', async () => [newFile('big.adoc', 'é'.repeat(131_073))]],
    ['one staged file used twice', async (world) => {
      const staged = await world.stage();
      return [addImage(staged, 'one.png'), addImage(staged, 'two.png')];
    }],
    ['two new files at one path', async () => [newFile(), newFile()]],
    ['a text file replaced as bytes', async (world) => [{ ...replaceCover(world, await world.stage()), fileNodeId: world.chapter }]],
  ])('refuses %s', async (_case, make) => {
    const world = await setUp();
    const result = await new CreateProposalUseCase(world.review).execute(REQUEST, proposal(await make(world)));
    expect(result).toMatchObject({ success: false, error: { name: 'ValidationError' } });
    expect(await stored(world)).toEqual([]);
  });

  it('counts each file as one suggestion against the proposal’s limit', async () => {
    const world = await setUp({ grant: { quotas: { editsPerDay: 10, openSuggestionsPerProject: 10, suggestionsPerProposal: 2 } } });
    const result = await new CreateProposalUseCase(world.review).execute(REQUEST, proposal([
      newFile('a.adoc'),
      { fileNodeId: world.chapter, anchor: { kind: 'lines', from: 3, to: 3 }, expected: 'The old text.', operation: 'REPLACE', text: 'The newer text.', rationale: null },
      newFile('b.adoc'),
    ]));
    expect(result).toMatchObject({ success: false, error: { refusal: { reason: 'quota' } } });
    expect(await stored(world)).toEqual([]);
  });

  it('counts the files with the text regions a proposal splits into', async () => {
    const world = await setUp({ grant: { quotas: { editsPerDay: 10, openSuggestionsPerProject: 10, suggestionsPerProposal: 2 } } });
    const two = await world.textFile(PROJECT, 'two.adoc', 'One.\n\nThe same.\n\nTwo.\n', 540);
    const result = await new CreateProposalUseCase(world.review).execute(REQUEST, proposal([
      newFile('a.adoc'),
      { fileNodeId: two, anchor: { kind: 'lines', from: 1, to: 5 }, expected: 'One.\n\nThe same.\n\nTwo.', operation: 'REPLACE', text: 'Uno.\n\nThe same.\n\nDos.', rationale: null },
    ]));
    expect(result).toMatchObject({ success: false, error: { refusal: { reason: 'quota' } } });
    expect(await stored(world)).toEqual([]);
  });

  it('is made in the name of the agent’s user', async () => {
    const world = await setUp();
    const result = await new CreateProposalUseCase(world.review).execute(REQUEST, proposal([newFile()]));
    if (!result.success) throw result.error;
    expect(result.value.suggestions[0]).toMatchObject({ authorId: USER, documentId: null });
  });
});
