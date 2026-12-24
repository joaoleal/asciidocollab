import { CreateHumanSuggestionUseCase, FileNodeId } from '../../../src';
import type { CreateHumanSuggestionInput } from '../../../src';
import { fakeFollowingRange } from '../../ports/storage/in-memory-collaborative-document-service';
import { OTHER_PROJECT, PROJECT, uuid } from '../agent/agent-read-world';
import { decisionWorld, EDITOR, VIEWER } from './decision-world';

async function setUp() {
  const world = await decisionWorld();
  const file = await world.textFile(PROJECT, 'one.adoc', 'The old text.', 500);
  const useCase = new CreateHumanSuggestionUseCase({
    reviews: world.reviews,
    members: world.members,
    fileNodes: world.fileNodes,
    documents: world.documents,
    events: world.events,
    auditLog: world.audit,
    clock: world.clock,
  });
  const input = (overrides: Partial<CreateHumanSuggestionInput> = {}): CreateHumanSuggestionInput => ({
    actorId: EDITOR,
    projectId: PROJECT,
    fileNodeId: file,
    anchor: { relPos: fakeFollowingRange(4, 7), quote: { prefix: 'The ', exact: 'old', suffix: ' text.' }, lineHint: 1, sectionId: null },
    text: 'new',
    rationale: ' Reads better. ',
    ...overrides,
  });
  return { ...world, file, useCase, input };
}

describe('CreateHumanSuggestionUseCase', () => {
  it('stores an editor’s suggestion like an agent’s, without a grant or a proposal', async () => {
    const { useCase, input, reviews, events, audit } = await setUp();
    const result = await useCase.execute(input());
    if (!result.success) throw result.error;
    expect(result.value).toMatchObject({ kind: 'suggestion', outcome: 'OPEN', body: 'Reads better.', authorId: EDITOR });
    expect(result.value.suggestion).toMatchObject({ operation: 'REPLACE', text: 'new', grantId: null, proposalId: null });
    expect(await reviews.countOpenSuggestions(PROJECT, null)).toBe(1);
    expect(events.published.map(({ event }) => event)).toEqual([{ type: 'review-items-changed', documentId: result.value.documentId?.value }]);
    expect(await audit.findAll()).toMatchObject([{ userId: EDITOR, metadata: { kind: 'suggestion' } }]);
  });

  it('is an insertion at an empty passage and a deletion without new text', async () => {
    const { useCase, input } = await setUp();
    const empty = { ...input().anchor, quote: { prefix: 'The ', exact: '', suffix: 'old' } };
    const insertion = await useCase.execute(input({ anchor: empty }));
    const deletion = await useCase.execute(input({ text: '' }));
    expect(insertion.success && insertion.value.suggestion).toMatchObject({ operation: 'INSERT', text: 'new' });
    expect(deletion.success && deletion.value.suggestion).toMatchObject({ operation: 'DELETE', text: null });
  });

  it('refuses viewers', async () => {
    const { useCase, input, reviews } = await setUp();
    expect(await useCase.execute(input({ actorId: VIEWER }))).toMatchObject({ success: false, error: { name: 'PermissionDeniedError' } });
    expect(await reviews.countOpenSuggestions(PROJECT, null)).toBe(0);
  });

  it('answers not found for a file that is missing, of another project, or not a text file', async () => {
    const { useCase, input, textFile, binaryFile } = await setUp();
    const elsewhere = await textFile(OTHER_PROJECT, 'two.adoc', 'The old text.', 510);
    const image = await binaryFile(PROJECT, 'cover.png', Buffer.from('x'), 520);
    for (const fileNodeId of [FileNodeId.create(uuid(900)), elsewhere, image]) {
      expect(await useCase.execute(input({ fileNodeId }))).toMatchObject({ success: false, error: { name: 'FileNodeNotFoundError' } });
    }
  });

  it.each<[string, Partial<CreateHumanSuggestionInput>]>([
    ['text that is already there', { text: 'old' }],
    ['an explanation that is too long', { rationale: 'x'.repeat(100_000) }],
    ['a text over 256 KiB', { text: 'é'.repeat(131_073) }],
  ])('refuses %s', async (_case, overrides) => {
    const { useCase, input } = await setUp();
    expect(await useCase.execute(input(overrides))).toMatchObject({ success: false, error: { name: 'ValidationError' } });
  });

  it('refuses a suggestion without a position to apply it at', async () => {
    const { useCase, input } = await setUp();
    const result = await useCase.execute(input({ anchor: { ...input().anchor, relPos: new Uint8Array() } }));
    expect(result).toMatchObject({ success: false, error: { name: 'AnchorInvalidError' } });
  });
});
