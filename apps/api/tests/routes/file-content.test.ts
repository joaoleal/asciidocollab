import Fastify from 'fastify';
import {
  GetFileNodeContentUseCase,
  SaveDocumentContentUseCase,
  PermissionDeniedError,
  FileNodeNotFoundError,
  ContentNotFoundError,
  MimeType,
  ApplyOutcomeUnknownError,
  CollaborativeDocumentUnavailableError,
  TextChangedError,
  textVersion,
} from '@asciidocollab/domain';
import { fileContentRoutes } from '../../src/routes/projects/file-content';
import { decorateApp } from '../helpers/decorate-app';
import { gitActivity } from '../helpers/git-activity';

jest.mock('../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _rep: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => '550e8400-e29b-41d4-a716-446655440001'),
}));

afterEach(() => jest.restoreAllMocks());

const PROJECT_ID = '550e8400-e29b-41d4-a716-446655440002';
const FILE_NODE_ID = '550e8400-e29b-41d4-a716-446655440003';
const CONTENT_ID = '660e8400-e29b-41d4-a716-446655440004';
const DOC_ID = '770e8400-e29b-41d4-a716-446655440005';
const YJS_STATE_ID = '880e8400-e29b-41d4-a716-446655440006';

function buildTestServer(options: { contentId?: string; activeSession?: boolean; role?: 'viewer' | 'editor' | 'owner' } = {}) {
  const app = Fastify();
  decorateApp(app, 'repos', {
    ...gitActivity(),
    auditLog: { save: jest.fn() },
    projectMember: { findByCompositeKey: jest.fn().mockResolvedValue({ role: { value: options.role ?? 'editor' } }) },
    fileNode: {
      findById: jest.fn().mockResolvedValue({ projectId: { value: PROJECT_ID }, path: { value: '/test.adoc' } }),
      whileInPlace: jest.fn(async (_id: unknown, work: (path: unknown) => Promise<unknown>) => ({ value: await work({ value: '/test.adoc' }) })),
    },
    document: {
      findByFileNodeId: jest.fn().mockResolvedValue({
        id: { value: DOC_ID },
        fileNodeId: { value: FILE_NODE_ID },
        contentId: { value: options.contentId ?? CONTENT_ID },
        yjsStateId: { value: YJS_STATE_ID },
        mimeType: { value: 'text/asciidoc' },
        createdAt: new Date('2024-01-01'),
        updatedAt: new Date('2024-01-01'),
      }),
      save: jest.fn().mockResolvedValue(undefined),
    },
    collaborationSession: {
      isActive: jest.fn().mockResolvedValue(options.activeSession ?? false),
    },
  });
  decorateApp(app, 'stores', {
    fileStore: {
      read: jest.fn().mockResolvedValue(Buffer.from('= Hello')),
      write: jest.fn().mockResolvedValue(undefined),
    },
    collaborativeContentEditor: { saveContent: jest.fn().mockResolvedValue({ success: true, value: undefined }) },
  });
  app.addContentTypeParser('text/plain', { parseAs: 'buffer' }, (_request, body, done) => done(null, body));
  decorateApp(app, 'config', { project: { fileContent: { rateLimitMax: 600, rateLimitWindow: 3_600_000 } } });
  decorateApp(app, 'fileTreeEventBus', { emit: jest.fn(), subscribe: jest.fn(), subscribeAll: jest.fn() });
  app.register(fileContentRoutes);
  return app;
}

/** Reads the fileTreeEventBus.emit mock off a built test server. */
function emitMock(app: ReturnType<typeof buildTestServer>) {
  return (app as unknown as { fileTreeEventBus: { emit: jest.Mock } }).fileTreeEventBus.emit;
}

describe('GET /projects/:projectId/files/:fileNodeId/content', () => {
  // Issue C10: ETag must be derived from contentId (a stable domain identifier)
  // not from an MD5 hash computed on every request.
  test('returns ETag header containing the document contentId', async () => {
    const app = buildTestServer({ contentId: CONTENT_ID });
    const response = await app.inject({
      method: 'GET',
      url: `/projects/${PROJECT_ID}/files/${FILE_NODE_ID}/content`,
    });
    expect(response.statusCode).toBe(200);
    const etag = response.headers['etag'];
    expect(etag).toBeDefined();
    // Must contain the contentId UUID, not an arbitrary hash
    expect(etag).toContain(CONTENT_ID);
  });

  test('ETag is stable across identical requests (same contentId → same ETag)', async () => {
    const app = buildTestServer({ contentId: CONTENT_ID });
    const first = await app.inject({ method: 'GET', url: `/projects/${PROJECT_ID}/files/${FILE_NODE_ID}/content` });
    const second = await app.inject({ method: 'GET', url: `/projects/${PROJECT_ID}/files/${FILE_NODE_ID}/content` });
    expect(first.headers['etag']).toBe(second.headers['etag']);
  });
});

describe('the version of a text document, which a save is made against', () => {
  const url = `/projects/${PROJECT_ID}/files/${FILE_NODE_ID}/content`;

  test('is served with the text', async () => {
    const app = buildTestServer();
    const response = await app.inject({ method: 'GET', url });
    expect(response.statusCode).toBe(200);
    expect(response.headers['text-version']).toBe(textVersion('= Hello'));
  });

  test('goes to the collaboration server with the save, and the saved text\'s version comes back', async () => {
    const app = buildTestServer();
    const response = await app.inject({
      method: 'PUT',
      url,
      payload: '= Updated',
      headers: { 'content-type': 'text/plain', 'if-text-version': textVersion('= Hello') },
    });
    expect(response.statusCode).toBe(204);
    expect(response.headers['text-version']).toBe(textVersion('= Updated'));
    expect(app.stores.collaborativeContentEditor.saveContent).toHaveBeenCalledWith(
      expect.objectContaining({ value: PROJECT_ID }),
      expect.objectContaining({ value: YJS_STATE_ID }),
      '= Updated',
      textVersion('= Hello'),
    );
  });

  test('answers 409 with the version the text is at, and saves nothing, when the text changed since', async () => {
    const app = buildTestServer();
    app.stores.collaborativeContentEditor.saveContent = jest.fn().mockResolvedValue({ success: false, error: new TextChangedError(textVersion('= Agent')) });
    const response = await app.inject({
      method: 'PUT',
      url,
      payload: '= Updated',
      headers: { 'content-type': 'text/plain', 'if-text-version': textVersion('= Hello') },
    });
    expect(response.statusCode).toBe(409);
    expect(response.headers['text-version']).toBe(textVersion('= Agent'));
    expect(JSON.parse(response.body).error).toEqual({
      code: 'TEXT_CHANGED',
      message: expect.stringMatching(/changed since/),
      currentVersion: textVersion('= Agent'),
    });
    expect(app.repos.document.save).not.toHaveBeenCalled();
    expect(emitMock(app)).not.toHaveBeenCalled();
  });
});

describe('GET /projects/:projectId/files/:fileNodeId/content headers', () => {
  const url = `/projects/${PROJECT_ID}/files/${FILE_NODE_ID}/content`;

  function served(value: { content: Buffer; mimeType: string; name: string; contentId?: string }) {
    jest.spyOn(GetFileNodeContentUseCase.prototype, 'execute').mockResolvedValue({
      success: true,
      value: { content: value.content, mimeType: MimeType.create(value.mimeType), name: value.name, ...(value.contentId === undefined ? {} : { contentId: value.contentId }) },
    });
    return buildTestServer().inject({ method: 'GET', url });
  }

  it('serves a document’s text inline, never sniffed', async () => {
    const response = await served({ content: Buffer.from('= Hello'), mimeType: 'text/asciidoc', name: 'test.adoc', contentId: CONTENT_ID });
    expect(response.statusCode).toBe(200);
    expect(response.body).toBe('= Hello');
    expect(response.headers).toMatchObject({ 'content-type': 'text/asciidoc', 'x-content-type-options': 'nosniff', 'content-disposition': 'inline' });
    expect(response.headers['content-security-policy']).toBeUndefined();
  });

  it('downloads a document stored with a type the app does not show, so it never opens as a page', async () => {
    const page = '<html xmlns="http://www.w3.org/1999/xhtml"><script>alert(1)</script></html>';
    const response = await served({ content: Buffer.from(page), mimeType: 'text/xml', name: 'notes.txt', contentId: CONTENT_ID });
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['content-disposition']).toMatch(/^attachment; filename="notes\.txt"/);
  });

  it('serves an SVG that arrived through git in a sandbox that runs no script and loads nothing', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
    const response = await served({ content: Buffer.from(svg), mimeType: 'image/svg+xml', name: 'logo.svg' });
    expect(response.statusCode).toBe(200);
    expect(response.headers).toMatchObject({
      'content-type': 'image/svg+xml',
      'x-content-type-options': 'nosniff',
      'content-disposition': 'inline',
      'content-security-policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'",
    });
  });

  it('serves a picture inline, for the image preview', async () => {
    const response = await served({ content: Buffer.from('png'), mimeType: 'image/png', name: 'photo.png' });
    expect(response.headers).toMatchObject({ 'content-type': 'image/png', 'x-content-type-options': 'nosniff', 'content-disposition': 'inline' });
    expect(response.headers['content-security-policy']).toBeUndefined();
  });

  it('downloads an asset in a format a browser runs as a page', async () => {
    const response = await served({ content: Buffer.from('<script>alert(1)</script>'), mimeType: 'text/html', name: 'big.html' });
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['content-disposition']).toMatch(/^attachment; filename="big\.html"/);
  });
});

describe('GET /projects/:projectId/files/:fileNodeId/content (error paths)', () => {
  it('returns 403 FORBIDDEN on PermissionDeniedError', async () => {
    jest.spyOn(GetFileNodeContentUseCase.prototype, 'execute').mockResolvedValue({
      success: false,
      error: new PermissionDeniedError(),
    });

    const app = buildTestServer();
    const result = await app.inject({ method: 'GET', url: `/projects/${PROJECT_ID}/files/${FILE_NODE_ID}/content` });
    expect(result.statusCode).toBe(403);
    expect(JSON.parse(result.body).error.code).toBe('FORBIDDEN');
  });

  it('returns 404 NOT_FOUND on FileNodeNotFoundError', async () => {
    jest.spyOn(GetFileNodeContentUseCase.prototype, 'execute').mockResolvedValue({
      success: false,
      error: new FileNodeNotFoundError(FILE_NODE_ID),
    });

    const app = buildTestServer();
    const result = await app.inject({ method: 'GET', url: `/projects/${PROJECT_ID}/files/${FILE_NODE_ID}/content` });
    expect(result.statusCode).toBe(404);
    expect(JSON.parse(result.body).error.code).toBe('NOT_FOUND');
  });

  it('returns 404 NOT_FOUND on ContentNotFoundError', async () => {
    jest.spyOn(GetFileNodeContentUseCase.prototype, 'execute').mockResolvedValue({
      success: false,
      error: new ContentNotFoundError(FILE_NODE_ID),
    });

    const app = buildTestServer();
    const result = await app.inject({ method: 'GET', url: `/projects/${PROJECT_ID}/files/${FILE_NODE_ID}/content` });
    expect(result.statusCode).toBe(404);
  });

  it('returns 500 INTERNAL_ERROR for unrecognised error', async () => {
    jest.spyOn(GetFileNodeContentUseCase.prototype, 'execute').mockResolvedValue({
      success: false,
      error: new Error('unknown') as never,
    });

    const app = buildTestServer();
    const result = await app.inject({ method: 'GET', url: `/projects/${PROJECT_ID}/files/${FILE_NODE_ID}/content` });
    expect(result.statusCode).toBe(500);
    expect(JSON.parse(result.body).error.code).toBe('INTERNAL_ERROR');
  });

  it('omits ETag header when contentId is absent', async () => {
    jest.spyOn(GetFileNodeContentUseCase.prototype, 'execute').mockResolvedValue({
      success: true,
      value: {
        content: Buffer.from('= Hello'),
        mimeType: { value: 'text/asciidoc' },
        contentId: null,
      } as never,
    });

    const app = buildTestServer();
    const result = await app.inject({ method: 'GET', url: `/projects/${PROJECT_ID}/files/${FILE_NODE_ID}/content` });
    expect(result.statusCode).toBe(200);
    expect(result.headers['etag']).toBeUndefined();
  });
});

describe('PUT /projects/:projectId/files/:fileNodeId/content (error paths)', () => {
  it('returns 403 FORBIDDEN on PermissionDeniedError', async () => {
    jest.spyOn(SaveDocumentContentUseCase.prototype, 'execute').mockResolvedValue({
      success: false,
      error: new PermissionDeniedError(),
    });

    const app = buildTestServer();
    const result = await app.inject({
      method: 'PUT',
      url: `/projects/${PROJECT_ID}/files/${FILE_NODE_ID}/content`,
      payload: '= Content',
      headers: { 'content-type': 'text/plain' },
    });
    expect(result.statusCode).toBe(403);
    expect(JSON.parse(result.body).error.code).toBe('FORBIDDEN');
  });

  it('returns 404 NOT_FOUND on FileNodeNotFoundError', async () => {
    jest.spyOn(SaveDocumentContentUseCase.prototype, 'execute').mockResolvedValue({
      success: false,
      error: new FileNodeNotFoundError(FILE_NODE_ID),
    });

    const app = buildTestServer();
    const result = await app.inject({
      method: 'PUT',
      url: `/projects/${PROJECT_ID}/files/${FILE_NODE_ID}/content`,
      payload: '= Content',
      headers: { 'content-type': 'text/plain' },
    });
    expect(result.statusCode).toBe(404);
  });

  it('returns 500 INTERNAL_ERROR for unrecognised error', async () => {
    jest.spyOn(SaveDocumentContentUseCase.prototype, 'execute').mockResolvedValue({
      success: false,
      error: new Error('unknown') as never,
    });

    const app = buildTestServer();
    const result = await app.inject({
      method: 'PUT',
      url: `/projects/${PROJECT_ID}/files/${FILE_NODE_ID}/content`,
      payload: '= Content',
      headers: { 'content-type': 'text/plain' },
    });
    expect(result.statusCode).toBe(500);
    expect(JSON.parse(result.body).error.code).toBe('INTERNAL_ERROR');
  });
});

describe('PUT /projects/:projectId/files/:fileNodeId/content', () => {
  // The client that saved can then ask with HEAD and If-None-Match whether the file changed since.
  test('returns an ETag header after successfully saving content', async () => {
    const app = buildTestServer();
    const response = await app.inject({
      method: 'PUT',
      url: `/projects/${PROJECT_ID}/files/${FILE_NODE_ID}/content`,
      payload: '= Updated',
      headers: { 'content-type': 'text/plain' },
    });
    expect(response.statusCode).toBe(204);
    expect(response.headers['etag']).toBeDefined();
    expect(typeof response.headers['etag']).toBe('string');
    expect((response.headers['etag'] as string).length).toBeGreaterThan(0);
  });

  test('emits a content-changed event for the saved file so open dependents refresh', async () => {
    jest.spyOn(SaveDocumentContentUseCase.prototype, 'execute').mockResolvedValue({
      success: true,
      value: { contentId: CONTENT_ID } as never,
    });

    const app = buildTestServer();
    const response = await app.inject({
      method: 'PUT',
      url: `/projects/${PROJECT_ID}/files/${FILE_NODE_ID}/content`,
      payload: '= Updated',
      headers: { 'content-type': 'text/plain' },
    });
    expect(response.statusCode).toBe(204);
    expect(emitMock(app)).toHaveBeenCalledWith(PROJECT_ID, { type: 'content-changed', fileNodeId: FILE_NODE_ID });
  });

  test('does not emit a content-changed event when the save is rejected', async () => {
    jest.spyOn(SaveDocumentContentUseCase.prototype, 'execute').mockResolvedValue({
      success: false,
      error: new PermissionDeniedError(),
    });

    const app = buildTestServer();
    await app.inject({
      method: 'PUT',
      url: `/projects/${PROJECT_ID}/files/${FILE_NODE_ID}/content`,
      payload: '= Updated',
      headers: { 'content-type': 'text/plain' },
    });
    expect(emitMock(app)).not.toHaveBeenCalled();
  });

  test('accepts JSON body (non-Buffer) and returns 204', async () => {
    jest.spyOn(SaveDocumentContentUseCase.prototype, 'execute').mockResolvedValue({
      success: true,
      value: { contentId: 'test-content-id' } as never,
    });

    const app = buildTestServer();
    const result = await app.inject({
      method: 'PUT',
      url: `/projects/${PROJECT_ID}/files/${FILE_NODE_ID}/content`,
      payload: { data: '= Hello' },
      headers: { 'content-type': 'application/json' },
    });
    expect(result.statusCode).toBe(204);
  });

  test('accepts string body (non-Buffer, non-JSON) and returns 204', async () => {
    jest.spyOn(SaveDocumentContentUseCase.prototype, 'execute').mockResolvedValue({
      success: true,
      value: { contentId: 'test-content-id' } as never,
    });

    const app = Fastify();
    decorateApp(app, 'repos', {
      ...gitActivity(),
    auditLog: { save: jest.fn() },
      projectMember: { findByCompositeKey: jest.fn().mockResolvedValue({ role: { value: 'editor' } }) },
      fileNode: { findById: jest.fn().mockResolvedValue({ projectId: { value: PROJECT_ID }, path: { value: '/test.adoc' } }) },
      document: {
        findByFileNodeId: jest.fn().mockResolvedValue({
          id: { value: '770e8400-e29b-41d4-a716-446655440005' },
          contentId: { value: 'test-content-id' },
          mimeType: { value: 'text/asciidoc' },
        }),
        save: jest.fn().mockResolvedValue(undefined),
      },
      collaborationSession: { isActive: jest.fn().mockResolvedValue(false) },
    });
    decorateApp(app, 'stores', {
      fileStore: { read: jest.fn().mockResolvedValue(Buffer.from('= Hello')), write: jest.fn().mockResolvedValue(undefined) },
    });
    app.addContentTypeParser('text/markdown', { parseAs: 'string' }, (_request, body, done) => done(null, body));
    decorateApp(app, 'config', { project: { fileContent: { rateLimitMax: 600, rateLimitWindow: 3_600_000 } } });
    decorateApp(app, 'fileTreeEventBus', { emit: jest.fn(), subscribe: jest.fn(), subscribeAll: jest.fn() });
    app.register(fileContentRoutes);
    await app.ready();

    const result = await app.inject({
      method: 'PUT',
      url: `/projects/${PROJECT_ID}/files/${FILE_NODE_ID}/content`,
      payload: '= Hello world',
      headers: { 'content-type': 'text/markdown' },
    });
    expect(result.statusCode).toBe(204);
    await app.close();
  });

  test('has the collaboration server put the saved text into the collaborative document and write the file', async () => {
    const app = buildTestServer();
    const response = await app.inject({
      method: 'PUT',
      url: `/projects/${PROJECT_ID}/files/${FILE_NODE_ID}/content`,
      payload: '= Updated',
      headers: { 'content-type': 'text/plain' },
    });
    expect(response.statusCode).toBe(204);
    expect(app.stores.collaborativeContentEditor.saveContent).toHaveBeenCalledWith(
      expect.objectContaining({ value: PROJECT_ID }),
      expect.objectContaining({ value: YJS_STATE_ID }),
      '= Updated',
      // A save that names no version replaces whatever the document holds.
      undefined,
    );
    expect(app.stores.fileStore.write).not.toHaveBeenCalled();
  });

  test('answers 503 and writes nothing when the collaboration server cannot take the save', async () => {
    const app = buildTestServer();
    app.stores.collaborativeContentEditor.saveContent = jest.fn().mockResolvedValue({ success: false, error: new CollaborativeDocumentUnavailableError() });
    const response = await app.inject({
      method: 'PUT',
      url: `/projects/${PROJECT_ID}/files/${FILE_NODE_ID}/content`,
      payload: '= Updated',
      headers: { 'content-type': 'text/plain' },
    });
    expect(response.statusCode).toBe(503);
    expect(JSON.parse(response.body).error.code).toBe('SERVICE_UNAVAILABLE');
    expect(app.stores.fileStore.write).not.toHaveBeenCalled();
    expect(app.repos.document.save).not.toHaveBeenCalled();
    expect(emitMock(app)).not.toHaveBeenCalled();
  });

  test('answers that the save may have landed, never that nothing was saved, when no answer confirmed it', async () => {
    const app = buildTestServer();
    app.stores.collaborativeContentEditor.saveContent = jest.fn().mockResolvedValue({ success: false, error: new ApplyOutcomeUnknownError() });
    const response = await app.inject({
      method: 'PUT',
      url: `/projects/${PROJECT_ID}/files/${FILE_NODE_ID}/content`,
      payload: '= Updated',
      headers: { 'content-type': 'text/plain' },
    });
    expect(response.statusCode).toBe(503);
    expect(response.headers['retry-after']).toBe('1');
    const { error } = JSON.parse(response.body);
    expect(error.code).toBe('SAVE_OUTCOME_UNKNOWN');
    expect(error.message).not.toMatch(/nothing was saved/i);
  });

  test('answers that the save may have landed, never a server error, when the text was taken and its content version could not be stored', async () => {
    const app = buildTestServer();
    app.repos.document.save = jest.fn().mockRejectedValue(new Error('The database is down'));
    const response = await app.inject({
      method: 'PUT',
      url: `/projects/${PROJECT_ID}/files/${FILE_NODE_ID}/content`,
      payload: '= Updated',
      headers: { 'content-type': 'text/plain' },
    });
    expect(response.statusCode).toBe(503);
    expect(response.headers['retry-after']).toBe('1');
    const { error } = JSON.parse(response.body);
    expect(error.code).toBe('SAVE_OUTCOME_UNKNOWN');
    expect(error.message).not.toMatch(/collaboration server/i);
  });

  test('returns 409 with { error: { code, message } } when a collaboration session is active', async () => {
    const app = buildTestServer({ activeSession: true });
    const response = await app.inject({
      method: 'PUT',
      url: `/projects/${PROJECT_ID}/files/${FILE_NODE_ID}/content`,
      payload: '= Updated',
      headers: { 'content-type': 'text/plain' },
    });
    expect(response.statusCode).toBe(409);
    const body = JSON.parse(response.body);
    expect(body.error).toEqual(expect.objectContaining({ code: 'CONFLICT' }));
    expect(typeof body.error.message).toBe('string');
  });

  test('refuses a viewer with 403, writes nothing and records the refusal', async () => {
    const app = buildTestServer({ role: 'viewer' });
    const response = await app.inject({
      method: 'PUT',
      url: `/projects/${PROJECT_ID}/files/${FILE_NODE_ID}/content`,
      payload: '= Overwritten by a viewer',
      headers: { 'content-type': 'text/plain' },
    });
    expect(response.statusCode).toBe(403);
    expect(JSON.parse(response.body).error.code).toBe('FORBIDDEN');
    expect(app.stores.fileStore.write).not.toHaveBeenCalled();
    expect(app.repos.document.save).not.toHaveBeenCalled();
    expect(emitMock(app)).not.toHaveBeenCalled();
    expect(app.repos.auditLog.save).toHaveBeenCalledWith(expect.objectContaining({ action: 'authz.denied', resourceId: FILE_NODE_ID }));
  });

  test('records the save in the audit log, with where the request came from', async () => {
    const app = buildTestServer({ role: 'owner' });
    const response = await app.inject({
      method: 'PUT',
      url: `/projects/${PROJECT_ID}/files/${FILE_NODE_ID}/content`,
      payload: '= Updated',
      headers: { 'content-type': 'text/plain', 'user-agent': 'save-test' },
    });
    expect(response.statusCode).toBe(204);
    expect(app.repos.auditLog.save).toHaveBeenCalledWith(expect.objectContaining({
      action: 'file.saved',
      resourceId: FILE_NODE_ID,
      metadata: expect.objectContaining({ path: '/test.adoc', origin: expect.objectContaining({ userAgent: 'save-test' }) }),
    }));
  });
});
