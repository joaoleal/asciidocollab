import rateLimit from '@fastify/rate-limit';
import Fastify from 'fastify';
import type { InjectOptions } from 'fastify';
import {
  CreateFileUseCase,
  DeleteFileUseCase,
  RenameFileUseCase,
  RenameSymbolUseCase,
  ReplaceProjectContentUseCase,
  SaveDocumentContentUseCase,
  UploadAssetUseCase,
  type GitOperationKind,
  type ProjectId,
} from '@asciidocollab/domain';
import { assetsRoutes } from '../../../src/routes/projects/assets';
import { fileContentRoutes } from '../../../src/routes/projects/file-content';
import { fileTreeCreateRoutes } from '../../../src/routes/projects/file-tree-create';
import { fileTreeDeleteRoutes } from '../../../src/routes/projects/file-tree-delete';
import { fileTreePatchRoutes } from '../../../src/routes/projects/file-tree-patch';
import { projectRefactoringRoutes } from '../../../src/routes/projects/refactoring';
import { projectSearchRoutes } from '../../../src/routes/projects/search';
import { decorateApp } from '../../helpers/decorate-app';

jest.mock('../../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _reply: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => '550e8400-e29b-41d4-a716-446655440001'),
}));

const PROJECT_ID = '550e8400-e29b-41d4-a716-446655440002';
const FILE_ID = '550e8400-e29b-41d4-a716-446655440003';
const FOLDER_ID = '550e8400-e29b-41d4-a716-446655440004';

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

async function buildServer(kind: GitOperationKind | null, role: string | null = 'owner') {
  const steps: string[] = [];
  const app = Fastify();
  await app.register(rateLimit, { global: false });
  app.addContentTypeParser('text/plain', { parseAs: 'buffer' }, (_request, body, done) => done(null, body));
  decorateApp(app, 'config', {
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
