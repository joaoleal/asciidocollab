import rateLimit from '@fastify/rate-limit';
import Fastify from 'fastify';
import type { FastifyInstance, InjectOptions } from 'fastify';
import {
  AcceptSuggestionsUseCase,
  AgentGrantId,
  AgentRefusal,
  ApprovePendingAction,
  CreateFileUseCase,
  DeleteFileUseCase,
  DocumentId,
  EditAgentFile,
  FileNodeId,
  GitWriteGuard,
  HeldEditExecutor,
  PendingAction,
  PendingActionId,
  RenameFileUseCase,
  RenameSymbolUseCase,
  ReplaceProjectContentUseCase,
  ReviewAnchor,
  ReviewComment,
  ReviewCommentId,
  SaveDocumentContentUseCase,
  Timestamps,
  UndoAcceptedChangesForUserUseCase,
  UploadAssetUseCase,
  UserId,
  type GitOperationKind,
  ProjectId,
  YjsStateId,
} from '@asciidocollab/domain';
import { agentEditsRoutes } from '../../../src/routes/agent/v1/edits';
import { assetsRoutes } from '../../../src/routes/projects/assets';
import { fileContentRoutes } from '../../../src/routes/projects/file-content';
import { fileTreeCreateRoutes } from '../../../src/routes/projects/file-tree-create';
import { fileTreeDeleteRoutes } from '../../../src/routes/projects/file-tree-delete';
import { fileTreePatchRoutes } from '../../../src/routes/projects/file-tree-patch';
import { pendingActionRoutes } from '../../../src/routes/projects/pending-actions';
import { projectRefactoringRoutes } from '../../../src/routes/projects/refactoring';
import { projectSearchRoutes } from '../../../src/routes/projects/search';
import { suggestionRoutes } from '../../../src/routes/projects/suggestions';
import { decorateApp } from '../../helpers/decorate-app';

jest.mock('../../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _reply: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => '550e8400-e29b-41d4-a716-446655440001'),
}));

const PROJECT_ID = '550e8400-e29b-41d4-a716-446655440002';
const FILE_ID = '550e8400-e29b-41d4-a716-446655440003';
const FOLDER_ID = '550e8400-e29b-41d4-a716-446655440004';

const DOCUMENT_ID = '550e8400-e29b-41d4-a716-446655440005';
const SUGGESTION_ID = '550e8400-e29b-41d4-a716-446655440006';
const ACTION_ID = '550e8400-e29b-41d4-a716-446655440007';
const GRANT_ID = '550e8400-e29b-41d4-a716-446655440008';
const SUGGESTED_AT = new Date('2026-12-20T12:00:00.000Z');

/** What applies accepted suggestions and undos to the live documents: the writing of both. */
const liveSide = { execute: async () => ({ success: false as const, error: new Error('unused') }) };

const boundary = '----write-during-git';
const upload: InjectOptions = {
  method: 'POST',
  url: `/projects/${PROJECT_ID}/assets?parentId=${FOLDER_ID}`,
  headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
  payload: `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\nContent-Type: image/png\r\n\r\nbytes\r\n--${boundary}--\r\n`,
};

/** Every request that writes to a project's files, with the use case that does the writing. */
const WRITES: ReadonlyArray<[string, { execute: unknown }, InjectOptions]> = [
  ['an upload', UploadAssetUseCase.prototype, upload],
  ['a save', SaveDocumentContentUseCase.prototype, {
    method: 'PUT',
    url: `/projects/${PROJECT_ID}/files/${FILE_ID}/content`,
    headers: { 'content-type': 'text/plain' },
    payload: '= Saved',
  }],
  ['a new file', CreateFileUseCase.prototype, {
    method: 'POST',
    url: `/projects/${PROJECT_ID}/files`,
    payload: { type: 'file', parentId: FOLDER_ID, name: 'new.adoc', mimeType: 'text/asciidoc' },
  }],
  ['a renamed file', RenameFileUseCase.prototype, {
    method: 'PATCH',
    url: `/projects/${PROJECT_ID}/files/${FILE_ID}`,
    payload: { name: 'renamed.adoc' },
  }],
  ['an accepted suggestion', liveSide, {
    method: 'POST',
    url: `/projects/${PROJECT_ID}/suggestions/accept`,
    payload: { items: [{ id: SUGGESTION_ID, updatedAt: SUGGESTED_AT.toISOString() }] },
  }],
  ['an undone accept', liveSide, {
    method: 'POST',
    url: `/projects/${PROJECT_ID}/suggestions/undo-accept`,
    payload: { changes: [{ fileId: FILE_ID, range: 'AAEC', expected: 'new', replacement: 'old' }] },
  }],
  ['an approved request of an agent', liveSide, { method: 'POST', url: `/projects/${PROJECT_ID}/pending-actions/${ACTION_ID}/approve` }],
  ['a deletion', DeleteFileUseCase.prototype, { method: 'DELETE', url: `/projects/${PROJECT_ID}/files/${FILE_ID}` }],
  ['a symbol rename', RenameSymbolUseCase.prototype, {
    method: 'POST',
    url: `/projects/${PROJECT_ID}/symbol-rename`,
    payload: { symbolKind: 'anchor', oldName: 'intro', newName: 'overview' },
  }],
  ['a replacement', ReplaceProjectContentUseCase.prototype, {
    method: 'POST',
    url: `/projects/${PROJECT_ID}/replace`,
    payload: {
      query: { query: 'foo', mode: 'literal', caseSensitive: true, wholeWord: false },
      replacement: 'bar',
      scope: 'project',
      files: [{ fileNodeId: FILE_ID, selections: [{ ordinal: 0, expectedText: 'foo' }] }],
    },
  }],
];

const LIMITS = { rateLimitMax: 60, rateLimitWindow: 60_000 };

/** An open suggestion as the store returns it. */
function openSuggestion(): ReviewComment {
  return new ReviewComment(
    ReviewCommentId.create(SUGGESTION_ID),
    ProjectId.create(PROJECT_ID),
    DocumentId.create(DOCUMENT_ID),
    null,
    'suggestion',
    '',
    null,
    null,
    null,
    null,
    null,
    null,
    new ReviewAnchor(new Uint8Array([1]), { prefix: '', exact: 'old', suffix: '' }, 1, null),
    new Timestamps(SUGGESTED_AT, SUGGESTED_AT),
    {
      operation: 'REPLACE',
      text: 'new',
      assetId: null,
      targetPath: null,
      targetFileNodeId: null,
      baseAssetSha256: null,
      outcome: 'OPEN',
      rejectReason: null,
      proposalId: null,
      grantId: null,
      answersThreadId: null,
      requestedById: null,
    },
  );
}

/** The accept and undo use cases as the container builds them, over the server's own stores. */
function suggestionDecisions(app: FastifyInstance) {
  const { projectMember, contentWrites, gitOperation, auditLog } = app.repos;
  const document = { id: DocumentId.create(DOCUMENT_ID), fileNodeId: FileNodeId.create(FILE_ID), yjsStateId: YjsStateId.create(DOCUMENT_ID) };
  const shared = {
    members: projectMember,
    auditLog,
    documents: { findById: async () => document, findByFileNodeId: async () => document },
    fileNodes: { findById: async () => ({ id: FileNodeId.create(FILE_ID), projectId: ProjectId.create(PROJECT_ID) }) },
    collaboration: { applySuggestions: () => liveSide.execute() },
    gitWriteGuard: new GitWriteGuard(contentWrites, gitOperation),
    grants: { findById: async () => null },
    clients: { findById: async () => null },
    events: { publish: jest.fn() },
    clock: { now: () => SUGGESTED_AT },
    collabDeadlineMs: 1000,
    reviews: {
      findSuggestions: async () => [openSuggestion()],
      claimForAccept: async () => [openSuggestion()],
      deleteAccepted: async () => {},
      markAcceptOutdated: async () => {},
    },
  };
  return {
    acceptSuggestions: new AcceptSuggestionsUseCase(shared as never),
    undoAcceptedChanges: new UndoAcceptedChangesForUserUseCase(shared as never),
  };
}

/** A held change as the store returns it, waiting or claimed by its approver. */
function heldChange(state: 'PENDING' | 'APPROVED'): PendingAction {
  return PendingAction.create({
    id: PendingActionId.create(ACTION_ID),
    projectId: ProjectId.create(PROJECT_ID),
    grantId: AgentGrantId.create(GRANT_ID),
    requestedById: null,
    kind: 'OVERSIZE_EDIT',
    payload: { fileNodeId: FILE_ID, edits: [{ anchor: 'AAEC', expected: 'old', replacement: 'new' }] },
    effects: ['Changes one.adoc'],
    state,
    decidedById: state === 'PENDING' ? null : UserId.create('550e8400-e29b-41d4-a716-446655440001'),
    decidedAt: state === 'PENDING' ? null : SUGGESTED_AT,
    failureReason: null,
    expiresAt: new Date(SUGGESTED_AT.getTime() + 1000),
    createdAt: SUGGESTED_AT,
  });
}

/** The agent's edit and the approval of a held one as the container builds them, for an agent that may edit or may not. */
function agentEdits(app: FastifyInstance, allowed: boolean) {
  const { projectMember, contentWrites, gitOperation, auditLog } = app.repos;
  const grant = { id: AgentGrantId.create(GRANT_ID), userId: UserId.create(GRANT_ID), agentClientId: UserId.create(GRANT_ID), scopes: [] };
  const file = { id: FileNodeId.create(FILE_ID), projectId: ProjectId.create(PROJECT_ID), type: { value: 'file' }, path: { value: '/one.adoc' } };
  const decision = { allowed: true, needsApproval: false, grant, role: 'owner', policy: { deletionThresholdPercent: 20, deletionThresholdChars: 2000 } };
  const shared = {
    members: projectMember,
    auditLog,
    gitWriteGuard: new GitWriteGuard(contentWrites, gitOperation),
    authorizer: { evaluate: async () => (allowed ? decision : { allowed: false, refusal: AgentRefusal.notInGrant() }) },
    settings: { defaults: async () => ({ batchMaxChanges: 100, batchMaxBytes: 1000 }) },
    consumeQuota: { execute: async () => ({ success: true, value: { used: 1, left: 1 } }) },
    fileNodes: { findById: async () => file },
    documents: { findByFileNodeId: async () => ({ id: DocumentId.create(DOCUMENT_ID), yjsStateId: YjsStateId.create(DOCUMENT_ID) }) },
    collaboration: { applyAnchoredEdits: () => liveSide.execute() },
    grants: { findById: async () => grant },
    clients: { findById: async () => null },
    events: { publish: jest.fn() },
    clock: { now: () => SUGGESTED_AT },
    collabDeadlineMs: 1000,
    intents: { begin: async () => {}, settle: async () => {} },
    pendingActions: { findById: async () => heldChange('PENDING'), claimForDecision: async () => heldChange('APPROVED'), save: async () => {} },
  };
  return {
    editFile: new EditAgentFile(shared as never),
    approvePendingAction: new ApprovePendingAction({ ...shared, executors: { OVERSIZE_EDIT: new HeldEditExecutor(shared as never) } } as never),
  };
}

async function buildServer(kind: GitOperationKind | null, role: string | null = 'owner') {
  const steps: string[] = [];
  const app = Fastify();
  await app.register(rateLimit, { global: false });
  app.addContentTypeParser('text/plain', { parseAs: 'buffer' }, (_request, body, done) => done(null, body));
  decorateApp(app, 'config', {
    agent: {
      browser: {
        suggestionCreate: LIMITS,
        suggestionAccept: LIMITS,
        suggestionUndoAccept: LIMITS,
        suggestionReject: LIMITS,
        pendingActionApprove: LIMITS,
        pendingActionReject: LIMITS,
      },
    },
    storage: { maxUploadSizeBytes: 1000 },
    project: {
      fileContent: LIMITS,
      refactoring: { ...LIMITS, suggestionRateLimitMax: 60, suggestionRateLimitWindow: 60_000 },
      search: {
        ...LIMITS,
        replaceRateLimitMax: 60,
        replaceRateLimitWindow: 60_000,
        maxMatchesReturned: 10,
        maxPatternLength: 10,
        perFileTimeBudgetMs: 10,
        maxFileBytes: 1000,
      },
    },
  });
  decorateApp(app, 'repos', {
    projectMember: { findByCompositeKey: jest.fn(async () => (role === null ? null : { role: { value: role } })) },
    fileNode: { findById: jest.fn(async () => null) },
    auditLog: { save: jest.fn() },
    gitOperation: {
      findActiveOperation: jest.fn(async () => {
        steps.push('looked');
        return kind === null ? null : { kind };
      }),
    },
    contentWrites: {
      during: async <T>(_projectId: ProjectId, write: () => Promise<T>) => {
        steps.push('announced');
        const result = await write();
        steps.push('over');
        return result;
      },
    },
  });
  decorateApp(app, 'agent', { ...suggestionDecisions(app), ...agentEdits(app, role !== null) });
  app.decorateRequest('agentAuth', { getter: () => ({ principal: { grantId: AgentGrantId.create(GRANT_ID) } }) } as never);
  decorateApp(app, 'stores', { fileStore: {} });
  decorateApp(app, 'fileTreeEventBus', { emit: jest.fn() });
  for (const routes of [
    assetsRoutes,
    fileContentRoutes,
    fileTreeCreateRoutes,
    fileTreeDeleteRoutes,
    fileTreePatchRoutes,
    projectRefactoringRoutes,
    projectSearchRoutes,
    suggestionRoutes,
    pendingActionRoutes,
    agentEditsRoutes,
  ]) {
    await app.register(routes);
  }
  await app.ready();
  return { app, steps };
}

/** Has the use case record when it writes; that it then fails does not matter here. */
function recordWriting(useCase: { execute: unknown }, steps: string[]) {
  return jest.spyOn(useCase, 'execute' as never).mockImplementation((async () => {
    steps.push('written');
    return { success: false, error: new Error('not part of this test') };
  }) as never);
}

describe.each(WRITES)('%s while git is at work in the files', (_name, useCase, request) => {
  afterEach(() => jest.restoreAllMocks());

  it.each<GitOperationKind>(['PULL', 'BRANCH_SWITCH', 'DISCARD', 'UNDO_PULL', 'IMPORT'])(
    'is refused with nothing written during a %s',
    async (kind) => {
      const { app, steps } = await buildServer(kind);
      recordWriting(useCase, steps);

      const response = await app.inject(request);

      expect(response.statusCode).toBe(409);
      expect(response.json().error.code).toBe('git_operation_in_progress');
      expect(steps).toEqual(['announced', 'looked', 'over']);
      await app.close();
    },
  );

  it.each<GitOperationKind | null>(['PUSH', 'FETCH', null])(
    'is announced before git is looked up, and until it is written, when git is at %s',
    async (kind) => {
      const { app, steps } = await buildServer(kind);
      recordWriting(useCase, steps);

      await app.inject(request);

      expect(steps).toEqual(['announced', 'looked', 'written', 'over']);
      await app.close();
    },
  );

  it('tells somebody who is not a member nothing about git', async () => {
    const { app, steps } = await buildServer('PULL', null);
    recordWriting(useCase, steps);

    const response = await app.inject(request);

    expect(response.statusCode).toBe(403);
    expect(steps).toEqual([]);
    await app.close();
  });
});

describe('an agent’s direct edit while git is at work in the files', () => {
  const request: InjectOptions = {
    method: 'POST',
    url: `/projects/${PROJECT_ID}/files/${FILE_ID}/edits`,
    payload: { baseVersion: 1, edits: [{ anchor: { lines: [1, 1] }, expected: 'old', replacement: 'new' }] },
  };

  afterEach(() => jest.restoreAllMocks());

  it('is refused with nothing written while git changes them', async () => {
    const { app, steps } = await buildServer('PULL');
    recordWriting(liveSide, steps);
    const response = await app.inject(request);
    expect(response.statusCode).toBe(409);
    expect(response.json().type).toContain('git_operation_in_progress');
    expect(steps).toEqual(['announced', 'looked', 'over']);
    await app.close();
  });

  it('is announced before git is looked up, and until it is written', async () => {
    const { app, steps } = await buildServer(null);
    recordWriting(liveSide, steps);
    await app.inject(request);
    expect(steps).toEqual(['announced', 'looked', 'written', 'over']);
    await app.close();
  });

  it('tells an agent outside its grant nothing about git', async () => {
    const { app, steps } = await buildServer('PULL', null);
    const response = await app.inject(request);
    expect(response.statusCode).toBe(404);
    expect(steps).toEqual([]);
    await app.close();
  });
});
