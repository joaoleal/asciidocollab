import { randomUUID } from 'node:crypto';
import {
  AgentClient,
  AgentClientId,
  AgentGrant,
  AgentGrantId,
  CountReviewQueueUseCase,
  Email,
  ContentId,
  Document,
  DocumentId,
  FileNode,
  FileNodeId,
  FileNodeType,
  FilePath,
  MimeType,
  Proposal,
  ProposalId,
  YjsStateId,
  GetReviewQueueUseCase,
  PendingAction,
  PendingActionId,
  PendingActionNotFoundError,
  PermissionDeniedError,
  Project,
  ProjectId,
  ProjectMember,
  ProjectName,
  ProjectNotFoundError,
  ReadPendingActionImageUseCase,
  ReadSuggestionImageUseCase,
  ReviewComment,
  ReviewCommentId,
  ReviewItemNotFoundError,
  Role,
  StagedAsset,
  StagedAssetId,
  Timestamps,
  User,
  UserId,
} from '../../../src';
import type { PendingActionKind } from '@asciidocollab/primitives';
import type { CountReviewQueueDependencies, ReviewQueueDependencies, ReviewQueueItem } from '../../../src';
import type { JsonObject } from '../../../src/types/json';
import { InMemoryAgentClientRepository } from '../../ports/agent/in-memory-agent-client.repository';
import { InMemoryAgentGrantRepository } from '../../ports/agent/in-memory-agent-grant.repository';
import { InMemoryPendingActionRepository } from '../../ports/agent/in-memory-pending-action.repository';
import { InMemoryStagedAssetRepository, InMemoryStagedAssetStore } from '../../ports/agent/in-memory-staged-asset.repository';
import { InMemoryDocumentRepository } from '../../ports/file-tree/in-memory-document.repository';
import { InMemoryFileNodeRepository } from '../../ports/file-tree/in-memory-file-node.repository';
import { InMemoryProposalRepository } from '../../ports/review/in-memory-proposal.repository';
import { InMemoryReviewCommentRepository } from '../../ports/review/in-memory-review-comment.repository';
import { makeFileSuggestion, makeSuggestion } from './suggestion-factory';
import { InMemoryProjectMemberRepository } from '../../ports/project/in-memory-project-member.repository';
import { InMemoryProjectRepository } from '../../ports/project/in-memory-project.repository';
import { InMemoryUserRepository } from '../../ports/user/in-memory-user.repository';

const NOW = new Date('2026-12-10T10:00:00Z');
const PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440011');
const OTHER_PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440012');
const MISSING_PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440019');
const EDITOR = UserId.create('550e8400-e29b-41d4-a716-446655440002');
const VIEWER = UserId.create('550e8400-e29b-41d4-a716-446655440003');
const STRANGER = UserId.create('550e8400-e29b-41d4-a716-446655440004');
const OWNER = UserId.create('550e8400-e29b-41d4-a716-446655440005');
const CLIENT = AgentClientId.create('550e8400-e29b-41d4-a716-446655440021');
const FILE = FileNodeId.create('550e8400-e29b-41d4-a716-446655440031');
const DOCUMENT = DocumentId.create('550e8400-e29b-41d4-a716-446655440041');
const OTHER_FILE = FileNodeId.create('550e8400-e29b-41d4-a716-446655440032');
const COVER = FileNodeId.create('550e8400-e29b-41d4-a716-446655440033');

/** The time some minutes after the base time, for the order. */
function minute(n: number): Date {
  return new Date(NOW.getTime() + n * 60_000);
}

/**
 * Builds a project with an editor and a viewer, an approved client named Writer, a grant for the
 * editor, and every store in memory.
 *
 * @returns The stores, the grant and the dependencies the use cases take.
 */
async function queueWorld() {
  const projects = new InMemoryProjectRepository();
  const members = new InMemoryProjectMemberRepository();
  const users = new InMemoryUserRepository();
  const grants = new InMemoryAgentGrantRepository();
  const clients = new InMemoryAgentClientRepository();
  const pendingActions = new InMemoryPendingActionRepository();
  await projects.save(new Project(PROJECT, ProjectName.create('Book'), null, [], FileNodeId.create(randomUUID())));
  await projects.save(new Project(OTHER_PROJECT, ProjectName.create('Articles'), null, [], FileNodeId.create(randomUUID())));
  for (const [id, role, name] of [[EDITOR, 'editor', 'Eddie'], [VIEWER, 'viewer', 'Vera']] as const) {
    await members.addMember(new ProjectMember(PROJECT, id, Role.create(role)));
    await users.save(new User(id, Email.create(`${name.toLowerCase()}@example.com`), name, 'hash', [], null, null, false));
  }
  await clients.save(
    AgentClient.create(
      {
        id: CLIENT,
        clientId: 'writer-agent',
        name: 'Writer',
        ownerUserId: null,
        redirectUris: ['https://agent.example.com/cb'],
        grantTypes: ['authorization_code'],
        secretHash: null,
        state: 'APPROVED',
        createdVia: 'ADMIN',
      },
      new Timestamps(NOW, NOW),
    ),
  );
  const grant = AgentGrant.create(
    {
      id: AgentGrantId.create(randomUUID()),
      userId: EDITOR,
      agentClientId: CLIENT,
      scopes: ['projects:read', 'files:read', 'files:delete'],
      pathPatterns: [],
      allowRequestsFromEditors: false,
      expiresAt: new Date('2027-01-01T00:00:00Z'),
      lastUsedAt: NOW,
      state: 'ACTIVE',
      pauseReason: null,
      pausedAt: null,
      revokedReason: null,
      quotas: { editsPerDay: 10, openSuggestionsPerProject: 10, suggestionsPerProposal: 10 },
      projects: [{ projectId: PROJECT, removedAt: null, removedReason: null }],
    },
    new Timestamps(NOW, NOW),
  );
  await grants.save(grant);
  const reviews = new InMemoryReviewCommentRepository();
  const proposals = new InMemoryProposalRepository(reviews);
  const fileNodes = new InMemoryFileNodeRepository();
  const documents = new InMemoryDocumentRepository();
  const root = FileNodeId.create(randomUUID());
  await fileNodes.save(new FileNode(root, PROJECT, null, 'root', FileNodeType.create('folder'), FilePath.create('/')));
  await fileNodes.save(new FileNode(FILE, PROJECT, root, 'install.adoc', FileNodeType.create('file'), FilePath.create('/install.adoc')));
  await fileNodes.save(new FileNode(COVER, PROJECT, root, 'cover.png', FileNodeType.create('file'), FilePath.create('/images/cover.png')));
  await documents.save(new Document(DOCUMENT, FILE, ContentId.create(randomUUID()), YjsStateId.create(randomUUID()), MimeType.create('text/asciidoc')));
  const stagedAssets = new InMemoryStagedAssetRepository();
  const stagedStore = new InMemoryStagedAssetStore();
  const dependencies: ReviewQueueDependencies & CountReviewQueueDependencies = {
    projects, members, pendingActions, grants, clients, users, reviews, proposals, fileNodes, documents, stagedAssets,
  };
  return { members, pendingActions, grant, reviews, proposals, stagedAssets, stagedStore, dependencies };
}

/** The id of an item, whichever kind it is. */
function idOf(item: ReviewQueueItem): string {
  return item.kind === 'suggestion' ? item.suggestion.id.value : item.action.id.value;
}

type QueueWorld = Awaited<ReturnType<typeof queueWorld>>;

/**
 * Stores a pending action.
 *
 * @param world - The world.
 * @param overrides - The fields that differ from an undecided delete of the first file in the project.
 * @param overrides.projectId - The project the action changes.
 * @param overrides.grantId - The grant that asked.
 * @param overrides.requestedById - Who asked the agent for it.
 * @param overrides.payload - The request the action replays.
 * @param overrides.minutes - Minutes after the base time it was requested, for the order.
 * @param overrides.kind - What the action does.
 * @returns The action.
 */
async function pending(
  world: QueueWorld,
  overrides: {
    projectId?: ProjectId; grantId?: AgentGrantId; requestedById?: UserId; payload?: JsonObject; minutes?: number; kind?: PendingActionKind;
  } = {},
): Promise<PendingAction> {
  const createdAt = new Date(NOW.getTime() + (overrides.minutes ?? 0) * 60_000);
  const action = PendingAction.create({
    id: PendingActionId.create(randomUUID()),
    projectId: overrides.projectId ?? PROJECT,
    grantId: overrides.grantId ?? world.grant.id,
    requestedById: overrides.requestedById ?? null,
    kind: overrides.kind ?? 'DELETE',
    payload: overrides.payload ?? { fileNodeId: FILE.value },
    effects: ['Deletes install.adoc'],
    state: 'PENDING',
    decidedById: null,
    decidedAt: null,
    failureReason: null,
    expiresAt: new Date(createdAt.getTime() + 86_400_000),
    createdAt,
  });
  await world.pendingActions.save(action);
  return action;
}

/**
 * Stages a file the way an agent's upload does.
 *
 * @param world - The world.
 * @param mimeType - What the bytes are.
 * @param bytes - The bytes.
 * @returns The staged file's id.
 */
async function staged(world: QueueWorld, mimeType: string, bytes = Buffer.from('bytes')): Promise<StagedAssetId> {
  const id = StagedAssetId.create(randomUUID());
  await world.stagedStore.put(id.value, bytes);
  await world.stagedAssets.save(
    StagedAsset.create({
      id, projectId: PROJECT, grantId: world.grant.id, mimeType, sizeBytes: bytes.length, sha256: 'a'.repeat(64), storageKey: id.value,
      expiresAt: new Date(NOW.getTime() + 86_400_000), createdAt: NOW,
    }),
  );
  return id;
}

/**
 * Stores a binary replacement and an upload waiting for approval, and a deletion.
 *
 * @param world - The world.
 * @param mimeType - What the staged bytes are.
 * @returns The three actions.
 */
async function binaryActions(world: QueueWorld, mimeType: string) {
  const replaced = await staged(world, mimeType);
  const replacement = await pending(world, {
    kind: 'BINARY_REPLACE',
    payload: { fileNodeId: FILE.value, path: 'cover.png', stagedAssetId: replaced.value, baseSha256: 'b'.repeat(64) },
  });
  const added = await staged(world, mimeType);
  const upload = await pending(world, { kind: 'DIRECT_WRITE', minutes: 1, payload: { form: 'upload', path: 'new.png', stagedAssetId: added.value } });
  const deletion = await pending(world, { minutes: 2 });
  return { replacement, upload, deletion };
}

describe('GetReviewQueueUseCase', () => {
  it('says which actions bring a new image, and which file it replaces', async () => {
    const world = await queueWorld();
    await binaryActions(world, 'image/png');
    const page = await new GetReviewQueueUseCase(world.dependencies).execute({
      actorId: VIEWER, projectId: PROJECT, grantId: null, fileNodeId: null, after: null, limit: 50,
    });
    if (!page.success) throw page.error;
    expect(page.value.items.map((item) => (item.kind === 'pending-action' ? item.image : 'suggestion'))).toEqual([
      { mediaType: 'image/png', replacedFileId: FILE },
      { mediaType: 'image/png', replacedFileId: null },
      null,
    ]);
  });

  it('shows no image for staged bytes that are not one', async () => {
    const world = await queueWorld();
    await binaryActions(world, 'application/pdf');
    const page = await new GetReviewQueueUseCase(world.dependencies).execute({
      actorId: VIEWER, projectId: PROJECT, grantId: null, fileNodeId: null, after: null, limit: 50,
    });
    if (!page.success) throw page.error;
    expect(page.value.items.map((item) => (item.kind === 'pending-action' ? item.image : 'suggestion'))).toEqual([null, null, null]);
  });

  it('shows any member the undecided pending actions, oldest first, with the agent and the member it acts for', async () => {
    const world = await queueWorld();
    const first = await pending(world);
    const second = await pending(world, { minutes: 1, payload: { fileNodeIds: [OTHER_FILE.value] } });
    await pending(world, { projectId: OTHER_PROJECT });

    const result = await new GetReviewQueueUseCase(world.dependencies).execute({
      actorId: VIEWER,
      projectId: PROJECT,
      grantId: null,
      fileNodeId: null,
      after: null,
      limit: 50,
    });

    if (!result.success) throw result.error;
    expect(result.value.total).toBe(2);
    expect(result.value.next).toBeNull();
    expect(result.value.items.map((item) => [item.kind, idOf(item), item.agentName, item.userName])).toEqual([
      ['pending-action', first.id.value, 'Writer', 'Eddie'],
      ['pending-action', second.id.value, 'Writer', 'Eddie'],
    ]);
  });

  it('names who asked for an action and tells each reader what they may decide about it', async () => {
    const world = await queueWorld();
    await world.members.addMember(new ProjectMember(PROJECT, OWNER, Role.create('owner')));
    await pending(world, { requestedById: VIEWER });
    const queue = new GetReviewQueueUseCase(world.dependencies);
    const seen = async (actorId: UserId) => {
      const page = await queue.execute({ actorId, projectId: PROJECT, grantId: null, fileNodeId: null, after: null, limit: 50 });
      return page.success ? page.value.items[0] : null;
    };

    expect(await seen(EDITOR)).toMatchObject({ requestedByName: 'Vera', mayApprove: true, mayReject: true });
    expect(await seen(OWNER)).toMatchObject({ mayApprove: true, mayReject: true });
    expect(await seen(VIEWER)).toMatchObject({ mayApprove: false, mayReject: false });
    await world.members.addMember(new ProjectMember(PROJECT, VIEWER, Role.create('editor')));
    expect(await seen(VIEWER)).toMatchObject({ mayApprove: false, mayReject: true });
  });

  it('filters by agent and by the file an action names, and pages', async () => {
    const world = await queueWorld();
    const first = await pending(world);
    const second = await pending(world, { minutes: 1, payload: { fileNodeIds: [OTHER_FILE.value, FILE.value] } });
    await pending(world, { minutes: 2, payload: { fileNodeId: OTHER_FILE.value } });
    const queue = new GetReviewQueueUseCase(world.dependencies);
    const input = { actorId: EDITOR, projectId: PROJECT, grantId: null, fileNodeId: null, after: null, limit: 50 };

    const byFile = await queue.execute({ ...input, fileNodeId: FILE });
    const byOtherAgent = await queue.execute({ ...input, grantId: AgentGrantId.create(randomUUID()) });
    const page = await queue.execute({ ...input, fileNodeId: FILE, limit: 1 });
    if (!page.success) throw page.error;
    const rest = await queue.execute({ ...input, fileNodeId: FILE, limit: 1, after: page.value.next });

    expect(byFile.success && byFile.value.items.map((item) => idOf(item))).toEqual([first.id.value, second.id.value]);
    expect(byOtherAgent.success && byOtherAgent.value.total).toBe(0);
    expect(page.value).toMatchObject({ total: 2, next: expect.stringContaining(first.id.value) });
    expect(rest.success && rest.value.items.map((item) => idOf(item))).toEqual([second.id.value]);
    expect(rest.success && rest.value.next).toBeNull();
  });

  it('reads what actions say only for the page asked for', async () => {
    const world = await queueWorld();
    const first = await pending(world);
    await pending(world, { minutes: 1 });
    const read = jest.spyOn(world.pendingActions, 'findSummaries');
    const page = await new GetReviewQueueUseCase(world.dependencies).execute({
      actorId: EDITOR, projectId: PROJECT, grantId: null, fileNodeId: null, after: null, limit: 1,
    });
    expect(page).toMatchObject({ value: { total: 2, items: [{ action: { effects: ['Deletes install.adoc'] } }] } });
    expect(read.mock.calls.flatMap(([, ids]) => ids.map(({ value }) => value))).toEqual([first.id.value]);
  });

  it('lists open and outdated suggestions among the actions, with their file, proposal and names', async () => {
    const world = await queueWorld();
    const { reviews, proposals, grant } = world;
    const proposal = Proposal.create({
      id: ProposalId.create(randomUUID()), projectId: PROJECT, grantId: grant.id, authorUserId: EDITOR, title: 'Clearer', rationale: 'Because.',
      answersThreadId: null, requestedById: VIEWER, createdAt: NOW,
    });
    const fromAgent = makeSuggestion({
      projectId: PROJECT, documentId: DOCUMENT, at: NOW, authorId: EDITOR, grantId: grant.id, proposalId: proposal.id, requestedById: VIEWER,
    });
    await proposals.create(proposal, [fromAgent], 10);
    const between = await pending(world, { minutes: 1 });
    const own = makeSuggestion({ projectId: PROJECT, documentId: null, at: new Date(NOW.getTime() + 120_000), authorId: EDITOR });
    await reviews.create(own);

    const input = { actorId: VIEWER, projectId: PROJECT, grantId: null, fileNodeId: null, after: null, limit: 50 };
    const queue = new GetReviewQueueUseCase(world.dependencies);
    const result = await queue.execute(input);
    if (!result.success) throw result.error;
    expect(result.value.items.map((item) => idOf(item))).toEqual([fromAgent.id.value, between.id.value, own.id.value]);
    expect(result.value.items[0]).toMatchObject({
      kind: 'suggestion', agentName: 'Writer', userName: 'Eddie', requestedByName: 'Vera', proposal: { title: 'Clearer' },
      file: { fileNodeId: FILE, path: 'install.adoc' },
    });
    expect(result.value.items[2]).toMatchObject({ kind: 'suggestion', agentName: null, userName: 'Eddie', file: null, proposal: null });

    const ofAgent = await queue.execute({ ...input, grantId: grant.id });
    expect(ofAgent.success && ofAgent.value.items.map((item) => idOf(item))).toEqual([fromAgent.id.value, between.id.value]);
    const inFile = await queue.execute({ ...input, fileNodeId: FILE });
    expect(inFile.success && inFile.value.items.map((item) => idOf(item))).toEqual([fromAgent.id.value, between.id.value]);
    const inOtherFile = await queue.execute({ ...input, fileNodeId: OTHER_FILE });
    expect(inOtherFile.success && inOtherFile.value.total).toBe(0);
  });

  it('still lists a replied-to suggestion as outdated once its file is deleted', async () => {
    const world = await queueWorld();
    const suggestion = makeSuggestion({ projectId: PROJECT, documentId: DOCUMENT, at: NOW, authorId: EDITOR });
    await world.reviews.create(suggestion);
    await world.reviews.create(new ReviewComment(ReviewCommentId.create(randomUUID()), PROJECT, DOCUMENT, suggestion.id, 'comment', 'Why?', VIEWER));
    world.reviews.loseDocument(DOCUMENT);
    const page = await new GetReviewQueueUseCase(world.dependencies).execute({
      actorId: VIEWER, projectId: PROJECT, grantId: null, fileNodeId: null, after: null, limit: 50,
    });
    if (!page.success) throw page.error;
    expect(page.value.items.map((item) => (item.kind === 'suggestion' ? [item.suggestion.id.value, item.suggestion.outcome, item.file] : null))).toEqual([
      [suggestion.id.value, 'OUTDATED', null],
    ]);
  });

  it('names the file a suggestion about a whole file creates or replaces, and the new image a binary one brings', async () => {
    const world = await queueWorld();
    const added = await staged(world, 'image/png');
    const replacing = await staged(world, 'image/svg+xml');
    const document = await staged(world, 'application/pdf');
    const suggestions = [
      makeFileSuggestion({ projectId: PROJECT, operation: 'CREATE_FILE', targetPath: 'chapters/two.adoc', at: minute(0) }),
      makeFileSuggestion({ projectId: PROJECT, operation: 'ADD_BINARY', targetPath: 'images/new.png', assetId: added.value, at: minute(1) }),
      makeFileSuggestion({ projectId: PROJECT, operation: 'REPLACE_BINARY', targetFileNodeId: COVER, assetId: replacing.value, baseAssetSha256: 'b'.repeat(64), at: minute(2) }),
      makeFileSuggestion({ projectId: PROJECT, operation: 'ADD_BINARY', targetPath: 'manual.pdf', assetId: document.value, at: minute(3) }),
      makeFileSuggestion({ projectId: PROJECT, operation: 'REPLACE_BINARY', targetFileNodeId: OTHER_FILE, assetId: added.value, at: minute(4) }),
    ];
    for (const item of suggestions) await world.reviews.create(item);
    const ofCover = await new GetReviewQueueUseCase(world.dependencies).execute({
      actorId: VIEWER, projectId: PROJECT, grantId: null, fileNodeId: COVER, after: null, limit: 50,
    });
    expect(ofCover.success && ofCover.value.items.map((item) => idOf(item))).toEqual([suggestions[2].id.value]);

    const page = await new GetReviewQueueUseCase(world.dependencies).execute({
      actorId: VIEWER, projectId: PROJECT, grantId: null, fileNodeId: null, after: null, limit: 50,
    });
    if (!page.success) throw page.error;
    expect(page.value.items.map((item) => (item.kind === 'suggestion' ? [item.file, item.image] : null))).toEqual([
      [{ fileNodeId: null, path: 'chapters/two.adoc' }, null],
      [{ fileNodeId: null, path: 'images/new.png' }, { mediaType: 'image/png', replacedFileId: null }],
      [{ fileNodeId: COVER, path: 'images/cover.png' }, { mediaType: 'image/svg+xml', replacedFileId: COVER }],
      [{ fileNodeId: null, path: 'manual.pdf' }, null],
      [null, { mediaType: 'image/png', replacedFileId: null }],
    ]);
  });

  it('continues after a page whose last item was decided meanwhile', async () => {
    const world = await queueWorld();
    const suggestions = [0, 1, 2].map((minute) => makeSuggestion({ projectId: PROJECT, documentId: DOCUMENT, at: new Date(NOW.getTime() + minute * 60_000) }));
    for (const item of suggestions) await world.reviews.create(item);
    const queue = new GetReviewQueueUseCase(world.dependencies);
    const input = { actorId: VIEWER, projectId: PROJECT, grantId: null, fileNodeId: null, after: null, limit: 2 };
    const first = await queue.execute(input);
    if (!first.success) throw first.error;
    await world.reviews.closeSuggestions(PROJECT, [{ id: suggestions[1].id, updatedAt: suggestions[1].updatedAt }], null);
    const second = await queue.execute({ ...input, after: first.value.next });
    expect(second.success && second.value.items.map((item) => idOf(item))).toEqual([suggestions[2].id.value]);
  });

  it('refuses a non-member and answers a missing project as not found', async () => {
    const world = await queueWorld();
    const queue = new GetReviewQueueUseCase(world.dependencies);
    const input = { projectId: PROJECT, grantId: null, fileNodeId: null, after: null, limit: 50 };

    const stranger = await queue.execute({ ...input, actorId: STRANGER });
    const missing = await queue.execute({ ...input, actorId: EDITOR, projectId: MISSING_PROJECT });

    expect(stranger.success ? null : stranger.error).toBeInstanceOf(PermissionDeniedError);
    expect(missing.success ? null : missing.error).toBeInstanceOf(ProjectNotFoundError);
  });
});

describe('CountReviewQueueUseCase', () => {
  it('counts what can be decided, zero when nothing waits', async () => {
    const world = await queueWorld();
    const count = new CountReviewQueueUseCase(world.dependencies);

    expect(await count.execute({ actorId: VIEWER, projectId: PROJECT })).toEqual({ success: true, value: { suggestions: 0, pendingActions: 0, total: 0 } });
    await pending(world);
    await pending(world, { minutes: 1 });
    await pending(world, { projectId: OTHER_PROJECT });

    expect(await count.execute({ actorId: VIEWER, projectId: PROJECT })).toEqual({ success: true, value: { suggestions: 0, pendingActions: 2, total: 2 } });
    await world.reviews.create(makeSuggestion({ projectId: PROJECT, documentId: DOCUMENT }));
    await world.reviews.create(makeSuggestion({ projectId: PROJECT, documentId: DOCUMENT, outcome: 'OUTDATED' }));
    expect(await count.execute({ actorId: VIEWER, projectId: PROJECT })).toEqual({ success: true, value: { suggestions: 1, pendingActions: 2, total: 3 } });
  });

  it('refuses a non-member and answers a missing project as not found', async () => {
    const world = await queueWorld();
    const count = new CountReviewQueueUseCase(world.dependencies);

    const stranger = await count.execute({ actorId: STRANGER, projectId: PROJECT });
    const missing = await count.execute({ actorId: EDITOR, projectId: MISSING_PROJECT });

    expect(stranger.success ? null : stranger.error).toBeInstanceOf(PermissionDeniedError);
    expect(missing.success ? null : missing.error).toBeInstanceOf(ProjectNotFoundError);
  });
});

/**
 * Builds the image reader over a world.
 *
 * @param world - The world.
 * @returns The use case.
 */
function reader(world: QueueWorld): ReadPendingActionImageUseCase {
  const { projects, members, pendingActions, stagedAssets } = world.dependencies;
  return new ReadPendingActionImageUseCase({ projects, members, pendingActions, stagedAssets, stagedStore: world.stagedStore });
}

describe('ReadPendingActionImageUseCase', () => {
  it('gives any member the new image of a waiting replacement or upload', async () => {
    const world = await queueWorld();
    const { replacement, upload } = await binaryActions(world, 'image/svg+xml');

    const read = await reader(world).execute({ actorId: VIEWER, projectId: PROJECT, actionId: replacement.id });
    const added = await reader(world).execute({ actorId: VIEWER, projectId: PROJECT, actionId: upload.id });

    expect(read).toEqual({ success: true, value: { mediaType: 'image/svg+xml', bytes: Buffer.from('bytes'), filename: 'cover.png' } });
    expect(added).toMatchObject({ success: true, value: { filename: 'new.png' } });
  });

  it('answers not found for an action with no image, a decided one, one of another project and staged bytes that are not one', async () => {
    const world = await queueWorld();
    const { replacement, deletion } = await binaryActions(world, 'image/png');
    const pdf = await binaryActions(world, 'application/pdf');
    const elsewhere = await pending(world, { projectId: OTHER_PROJECT });
    await world.pendingActions.claimForDecision(PROJECT, replacement.id, { state: 'REJECTED', by: EDITOR, at: NOW });

    for (const action of [deletion, replacement, pdf.upload, elsewhere]) {
      const result = await reader(world).execute({ actorId: VIEWER, projectId: PROJECT, actionId: action.id });
      expect(result.success ? null : result.error).toBeInstanceOf(PendingActionNotFoundError);
    }
  });

  it('refuses a non-member and answers a missing project as not found', async () => {
    const world = await queueWorld();
    const { upload } = await binaryActions(world, 'image/png');

    const stranger = await reader(world).execute({ actorId: STRANGER, projectId: PROJECT, actionId: upload.id });
    const missing = await reader(world).execute({ actorId: EDITOR, projectId: MISSING_PROJECT, actionId: upload.id });

    expect(stranger.success ? null : stranger.error).toBeInstanceOf(PermissionDeniedError);
    expect(missing.success ? null : missing.error).toBeInstanceOf(ProjectNotFoundError);
  });
});

/**
 * Builds the suggestion image reader over a world.
 *
 * @param world - The world.
 * @returns The use case.
 */
function suggestionReader(world: QueueWorld): ReadSuggestionImageUseCase {
  const { projects, members, reviews, stagedAssets, fileNodes, documents } = world.dependencies;
  return new ReadSuggestionImageUseCase({ projects, members, reviews, stagedAssets, fileNodes, documents, stagedStore: world.stagedStore });
}

/**
 * Stores a suggestion to replace the cover with staged bytes.
 *
 * @param world - The world.
 * @param mimeType - What the staged bytes are.
 * @returns The stored suggestion.
 */
async function imageSuggestion(world: QueueWorld, mimeType = 'image/svg+xml') {
  const id = await staged(world, mimeType, Buffer.from('<svg/>'));
  const item = makeFileSuggestion({ projectId: PROJECT, operation: 'REPLACE_BINARY', targetFileNodeId: COVER, assetId: id.value, baseAssetSha256: 'b'.repeat(64) });
  await world.reviews.create(item);
  return item;
}

describe('ReadSuggestionImageUseCase', () => {
  it('gives any member the new image a binary suggestion brings, unchanged, named after the file it replaces', async () => {
    const world = await queueWorld();
    const replacing = await imageSuggestion(world);
    const png = await staged(world, 'image/png');
    const added = makeFileSuggestion({ projectId: PROJECT, operation: 'ADD_BINARY', targetPath: 'images/new.png', assetId: png.value });
    await world.reviews.create(added);

    expect(await suggestionReader(world).execute({ actorId: VIEWER, projectId: PROJECT, suggestionId: replacing.id })).toEqual({
      success: true, value: { mediaType: 'image/svg+xml', bytes: Buffer.from('<svg/>'), filename: 'cover.png' },
    });
    expect(await suggestionReader(world).execute({ actorId: VIEWER, projectId: PROJECT, suggestionId: added.id })).toMatchObject({
      success: true, value: { mediaType: 'image/png', filename: 'new.png' },
    });
  });

  it('answers not found for a text suggestion, staged bytes that are no image, ones that are gone, and a missing suggestion', async () => {
    const world = await queueWorld();
    const text = makeSuggestion({ projectId: PROJECT, documentId: DOCUMENT });
    await world.reviews.create(text);
    const pdf = await imageSuggestion(world, 'application/pdf');
    const gone = await imageSuggestion(world);
    const goneId = gone.suggestion?.assetId;
    if (goneId === null || goneId === undefined) throw new Error('no staged file');
    await world.stagedAssets.delete(StagedAssetId.create(goneId));

    for (const suggestionId of [text.id, pdf.id, gone.id, ReviewCommentId.create(randomUUID())]) {
      const result = await suggestionReader(world).execute({ actorId: VIEWER, projectId: PROJECT, suggestionId });
      expect(result.success ? null : result.error).toBeInstanceOf(ReviewItemNotFoundError);
    }
  });

  it('refuses a non-member and answers a missing project as not found', async () => {
    const world = await queueWorld();
    const item = await imageSuggestion(world);

    const stranger = await suggestionReader(world).execute({ actorId: STRANGER, projectId: PROJECT, suggestionId: item.id });
    const missing = await suggestionReader(world).execute({ actorId: EDITOR, projectId: MISSING_PROJECT, suggestionId: item.id });

    expect(stranger.success ? null : stranger.error).toBeInstanceOf(PermissionDeniedError);
    expect(missing.success ? null : missing.error).toBeInstanceOf(ProjectNotFoundError);
  });
});
