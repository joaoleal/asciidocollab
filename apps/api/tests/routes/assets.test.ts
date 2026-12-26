import Fastify from 'fastify';
import {
  UploadAssetUseCase,
  GetAssetContentUseCase,
  GetAssetContentByPathUseCase,
  PermissionDeniedError,
  FileNodeNotFoundError,
  FileConflictError,
  ValidationError,
  ContentNotFoundError,
  UnsupportedFileNameError,
  UnsupportedMediaTypeError,
  UploadTooLargeError,
  FileNode,
  FileNodeId,
  FileNodeType,
  FilePath,
  ProjectId,
} from '@asciidocollab/domain';
import { assetsRoutes } from '../../src/routes/projects/assets';
import { decorateApp } from '../helpers/decorate-app';
import { gitActivity } from '../helpers/git-activity';
import { MagicByteMediaTypeSniffer, StrictSvgValidator } from '@asciidocollab/infrastructure';

/** The content checks the server runs, real ones. */
const UPLOAD_CHECKS = {
  sniffer: new MagicByteMediaTypeSniffer(),
  svgValidator: new StrictSvgValidator({ maxBytes: 20_971_520, maxDepth: 64, maxElements: 50_000 }),
};

jest.mock('../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _reply: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => '550e8400-e29b-41d4-a716-446655440001'),
}));

const PROJECT_ID = '550e8400-e29b-41d4-a716-446655440002';
const PARENT_ID = '550e8400-e29b-41d4-a716-446655440003';
const ASSET_ID = '550e8400-e29b-41d4-a716-446655440004';

async function buildTestServer() {
  const app = Fastify();
  decorateApp(app, 'repos', {
    ...gitActivity(),
    projectMember: { findByCompositeKey: jest.fn().mockResolvedValue({ role: { value: 'editor' } }) },
    fileNode: { findById: jest.fn().mockResolvedValue(null) },
    asset: { findById: jest.fn().mockResolvedValue(null), save: jest.fn() },
    systemSetting: { get: jest.fn().mockResolvedValue(null) },
    auditLog: { save: jest.fn() },
  });
  decorateApp(app, 'stores', {
    fileStore: { write: jest.fn().mockResolvedValue(undefined), read: jest.fn().mockResolvedValue(Buffer.from('img')) },
  });
  decorateApp(app, 'config', { storage: { maxUploadSizeBytes: 20_971_520 } });
  decorateApp(app, 'services', { uploadChecks: UPLOAD_CHECKS });
  decorateApp(app, 'fileTreeEventBus', { emit: jest.fn() });
  await app.register(assetsRoutes);
  await app.ready();
  return app;
}

function multipartBody(filename: string | null) {
  if (!filename) {
    return '--boundary\r\nContent-Disposition: form-data; name="text"\r\n\r\nvalue\r\n--boundary--';
  }
  return [
    '--boundary',
    `Content-Disposition: form-data; name="file"; filename="${filename}"`,
    'Content-Type: image/png',
    '',
    'iVBORw0KGgo=',
    '--boundary--',
  ].join('\r\n');
}

const multipartHeaders = { 'content-type': 'multipart/form-data; boundary=boundary' };

describe('POST /projects/:projectId/assets', () => {
  it('returns 201 with assetId on success', async () => {
    jest.spyOn(UploadAssetUseCase.prototype, 'execute').mockResolvedValue({
      success: true,
      value: {
        fileNodeId: { value: ASSET_ID } as never,
        storagePath: `/assets/${ASSET_ID}`,
      },
    });

    const app = await buildTestServer();
    const response = await app.inject({
      method: 'POST',
      url: `/projects/${PROJECT_ID}/assets?parentId=${PARENT_ID}`,
      headers: multipartHeaders,
      payload: multipartBody('image.png'),
    });

    expect(response.statusCode).toBe(201);
    const body = JSON.parse(response.body);
    expect(body.assetId).toBe(ASSET_ID);
    await app.close();
  });

  it('returns 400 when no file is provided', async () => {
    const app = await buildTestServer();
    const response = await app.inject({
      method: 'POST',
      url: `/projects/${PROJECT_ID}/assets?parentId=${PARENT_ID}`,
      headers: multipartHeaders,
      payload: multipartBody(null),
    });

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body).error.code).toBe('VALIDATION_ERROR');
    await app.close();
  });

  it('returns 403 on PermissionDeniedError', async () => {
    jest.spyOn(UploadAssetUseCase.prototype, 'execute').mockResolvedValue({
      success: false,
      error: new PermissionDeniedError(),
    });

    const app = await buildTestServer();
    const response = await app.inject({
      method: 'POST',
      url: `/projects/${PROJECT_ID}/assets?parentId=${PARENT_ID}`,
      headers: multipartHeaders,
      payload: multipartBody('image.png'),
    });

    expect(response.statusCode).toBe(403);
    expect(JSON.parse(response.body).error.code).toBe('FORBIDDEN');
    await app.close();
  });

  it('returns 415 with the reasons when the content is refused', async () => {
    jest.spyOn(UploadAssetUseCase.prototype, 'execute').mockResolvedValue({
      success: false,
      error: new UnsupportedMediaTypeError(['a script element', 'a link that leaves the file (javascript:x)']),
    });

    const app = await buildTestServer();
    const response = await app.inject({
      method: 'POST',
      url: `/projects/${PROJECT_ID}/assets?parentId=${PARENT_ID}`,
      headers: multipartHeaders,
      payload: multipartBody('bad.exe'),
    });

    expect(response.statusCode).toBe(415);
    expect(JSON.parse(response.body).error).toEqual({
      code: 'UNSUPPORTED_MEDIA_TYPE',
      message: 'The file was refused: a script element; a link that leaves the file (javascript:x)',
      reasons: ['a script element', 'a link that leaves the file (javascript:x)'],
    });
    await app.close();
  });

  it('returns 413 when the file is larger than the limit', async () => {
    jest.spyOn(UploadAssetUseCase.prototype, 'execute').mockResolvedValue({
      success: false,
      error: new UploadTooLargeError(1024),
    });

    const app = await buildTestServer();
    const response = await app.inject({
      method: 'POST',
      url: `/projects/${PROJECT_ID}/assets?parentId=${PARENT_ID}`,
      headers: multipartHeaders,
      payload: multipartBody('huge.bin'),
    });

    expect(response.statusCode).toBe(413);
    expect(JSON.parse(response.body).error.code).toBe('FILE_TOO_LARGE');
    await app.close();
  });

  it('returns 400 for any other invalid upload', async () => {
    jest.spyOn(UploadAssetUseCase.prototype, 'execute').mockResolvedValue({
      success: false,
      error: new ValidationError('Something else is wrong'),
    });

    const app = await buildTestServer();
    const response = await app.inject({
      method: 'POST',
      url: `/projects/${PROJECT_ID}/assets?parentId=${PARENT_ID}`,
      headers: multipartHeaders,
      payload: multipartBody('image.png'),
    });

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body).error.code).toBe('VALIDATION_ERROR');
    await app.close();
  });

  it('returns 409 on FileConflictError', async () => {
    jest.spyOn(UploadAssetUseCase.prototype, 'execute').mockResolvedValue({
      success: false,
      error: new FileConflictError('image.png'),
    });

    const app = await buildTestServer();
    const response = await app.inject({
      method: 'POST',
      url: `/projects/${PROJECT_ID}/assets?parentId=${PARENT_ID}`,
      headers: multipartHeaders,
      payload: multipartBody('image.png'),
    });

    expect(response.statusCode).toBe(409);
    expect(JSON.parse(response.body).error.code).toBe('CONFLICT');
    await app.close();
  });

  it('returns 404 on FileNodeNotFoundError', async () => {
    jest.spyOn(UploadAssetUseCase.prototype, 'execute').mockResolvedValue({
      success: false,
      error: new FileNodeNotFoundError(PARENT_ID),
    });

    const app = await buildTestServer();
    const response = await app.inject({
      method: 'POST',
      url: `/projects/${PROJECT_ID}/assets?parentId=${PARENT_ID}`,
      headers: multipartHeaders,
      payload: multipartBody('image.png'),
    });

    expect(response.statusCode).toBe(404);
    expect(JSON.parse(response.body).error.code).toBe('NOT_FOUND');
    await app.close();
  });

  it('hands the use case a name that is not ASCII exactly as the browser sent it', async () => {
    jest.restoreAllMocks();
    const execute = jest.spyOn(UploadAssetUseCase.prototype, 'execute').mockResolvedValue({
      success: true,
      value: { fileNodeId: { value: ASSET_ID } as never, storagePath: '/Übersicht [v2] 50% #1.png' },
    });

    const app = await buildTestServer();
    const response = await app.inject({
      method: 'POST',
      url: `/projects/${PROJECT_ID}/assets?parentId=${PARENT_ID}`,
      headers: multipartHeaders,
      payload: Buffer.from(multipartBody('Übersicht [v2] 50% #1.png'), 'utf8'),
    });

    expect(response.statusCode).toBe(201);
    expect(execute.mock.calls[0]?.[3]).toBe('Übersicht [v2] 50% #1.png');
    await app.close();
  });

  it('answers 400 with the reason when the file name cannot be used', async () => {
    jest.spyOn(UploadAssetUseCase.prototype, 'execute').mockResolvedValue({
      success: false,
      error: new UnsupportedFileNameError('This name cannot be used: Windows reserves it for a device.'),
    });

    const app = await buildTestServer();
    const response = await app.inject({
      method: 'POST',
      url: `/projects/${PROJECT_ID}/assets?parentId=${PARENT_ID}`,
      headers: multipartHeaders,
      payload: multipartBody('CON.png'),
    });

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body).error).toEqual({
      code: 'UNSUPPORTED_NAME',
      message: 'This name cannot be used: Windows reserves it for a device.',
    });
    await app.close();
  });

  it('refuses a file named after the platform metadata before anything is stored', async () => {
    jest.restoreAllMocks();
    const execute = jest.spyOn(UploadAssetUseCase.prototype, 'execute');

    const app = await buildTestServer();
    const response = await app.inject({
      method: 'POST',
      url: `/projects/${PROJECT_ID}/assets?parentId=${PARENT_ID}`,
      headers: multipartHeaders,
      payload: multipartBody('.collab'),
    });

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body).error.code).toBe('RESERVED_PATH');
    expect(execute).not.toHaveBeenCalled();
    await app.close();
  });

  it('returns 500 for unrecognised error', async () => {
    jest.spyOn(UploadAssetUseCase.prototype, 'execute').mockResolvedValue({
      success: false,
      error: new Error('db down') as never,
    });

    const app = await buildTestServer();
    const response = await app.inject({
      method: 'POST',
      url: `/projects/${PROJECT_ID}/assets?parentId=${PARENT_ID}`,
      headers: multipartHeaders,
      payload: multipartBody('image.png'),
    });

    expect(response.statusCode).toBe(500);
    expect(JSON.parse(response.body).error.code).toBe('INTERNAL_ERROR');
    await app.close();
  });
});

describe('POST /projects/:projectId/assets stores a file by what it holds', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
  });

  const parentFolder = new FileNode(
    FileNodeId.create(PARENT_ID),
    ProjectId.create(PROJECT_ID),
    null,
    'root',
    FileNodeType.create('folder'),
    FilePath.create('/'),
  );

  /** A server running the real upload, with spies on the two rows a file can be recorded as. */
  async function buildUploadServer() {
    const documentSave = jest.fn().mockResolvedValue(undefined);
    const assetSave = jest.fn().mockResolvedValue(undefined);
    const app = Fastify();
    decorateApp(app, 'repos', {
      ...gitActivity(),
      projectMember: { findByCompositeKey: jest.fn().mockResolvedValue({ role: { value: 'editor' } }) },
      fileNode: {
        findById: jest.fn().mockResolvedValue(parentFolder),
        add: jest.fn(async (_node: unknown, _folder: unknown, makeOnDisk: () => Promise<unknown>) => makeOnDisk()),
      },
      asset: { save: assetSave },
      document: { save: documentSave },
      systemSetting: { get: jest.fn().mockResolvedValue(null) },
      auditLog: { save: jest.fn().mockResolvedValue(undefined) },
    });
    decorateApp(app, 'stores', {
      fileStore: { createExclusive: jest.fn().mockResolvedValue({ success: true, value: undefined }), remove: jest.fn() },
    });
    decorateApp(app, 'config', { storage: { maxUploadSizeBytes: 20_971_520 } });
    decorateApp(app, 'services', { uploadChecks: UPLOAD_CHECKS });
    decorateApp(app, 'fileTreeEventBus', { emit: jest.fn() });
    await app.register(assetsRoutes);
    await app.ready();
    return { app, documentSave, assetSave };
  }

  /** A multipart body carrying one file with the type a browser gives it. */
  function upload(filename: string, contentType: string, content: Buffer): Buffer {
    return Buffer.concat([
      Buffer.from(
        `--boundary\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`,
      ),
      content,
      Buffer.from('\r\n--boundary--'),
    ]);
  }

  it.each([
    ['.gitignore', 'application/octet-stream', 'node_modules/\n'],
    ['README.md', 'text/markdown', '# Read me\n'],
    ['package.json', 'application/json', '{ "name": "x" }\n'],
  ])('records an uploaded %s as an editable document', async (name, type, content) => {
    const { app, documentSave, assetSave } = await buildUploadServer();
    const response = await app.inject({
      method: 'POST',
      url: `/projects/${PROJECT_ID}/assets?parentId=${PARENT_ID}`,
      headers: multipartHeaders,
      payload: upload(name, type, Buffer.from(content)),
    });

    expect(response.statusCode).toBe(201);
    expect(documentSave).toHaveBeenCalledTimes(1);
    expect(assetSave).not.toHaveBeenCalled();
    await app.close();
  });

  it.each([
    ['logo.png', 'image/png', Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00])],
    ['manual.pdf', 'application/pdf', Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2D, 0x00, 0xFF])],
  ])('records an uploaded %s as an asset', async (name, type, content) => {
    const { app, documentSave, assetSave } = await buildUploadServer();
    const response = await app.inject({
      method: 'POST',
      url: `/projects/${PROJECT_ID}/assets?parentId=${PARENT_ID}`,
      headers: multipartHeaders,
      payload: upload(name, type, content),
    });

    expect(response.statusCode).toBe(201);
    expect(assetSave).toHaveBeenCalledTimes(1);
    expect(documentSave).not.toHaveBeenCalled();
    await app.close();
  });

  it.each([
    ['page.png', 'image/png', '<!doctype html><script>alert(1)</script>', /its content is not image\/png/],
    ['chart.svg', 'image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', /a script element/],
  ])('refuses a person’s %s whose content is unsafe or not its type, storing nothing', async (name, type, content, reason) => {
    const { app, documentSave, assetSave } = await buildUploadServer();
    const response = await app.inject({
      method: 'POST',
      url: `/projects/${PROJECT_ID}/assets?parentId=${PARENT_ID}`,
      headers: multipartHeaders,
      payload: upload(name, type, Buffer.from(content)),
    });

    expect(response.statusCode).toBe(415);
    expect(JSON.parse(response.body).error.message).toMatch(reason);
    expect(assetSave).not.toHaveBeenCalled();
    expect(documentSave).not.toHaveBeenCalled();
    await app.close();
  });
});

describe('GET /projects/:projectId/assets/:assetId', () => {
  const mockBytes = Buffer.from('PNG_DATA');
  const successValue = {
    bytes: mockBytes,
    mimeType: { value: 'image/png' },
    filename: 'image.png',
  };

  it('returns 200 with content-type and content-disposition headers', async () => {
    jest.spyOn(GetAssetContentUseCase.prototype, 'execute').mockResolvedValue({
      success: true,
      value: successValue as never,
    });

    const app = await buildTestServer();
    const response = await app.inject({
      method: 'GET',
      url: `/projects/${PROJECT_ID}/assets/${ASSET_ID}`,
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('image/png');
    expect(response.headers['content-disposition']).toContain('image.png');
    await app.close();
  });

  it('names a download whose name is not ASCII so the browser keeps the name', async () => {
    jest.spyOn(GetAssetContentUseCase.prototype, 'execute').mockResolvedValue({
      success: true,
      value: { ...successValue, filename: 'Übersicht (1).png' } as never,
    });

    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: `/projects/${PROJECT_ID}/assets/${ASSET_ID}` });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-disposition']).toBe(
      `attachment; filename="bersicht (1).png"; filename*=UTF-8''%C3%9Cbersicht%20%281%29.png`,
    );
    await app.close();
  });

  it('returns 403 on PermissionDeniedError', async () => {
    jest.spyOn(GetAssetContentUseCase.prototype, 'execute').mockResolvedValue({
      success: false,
      error: new PermissionDeniedError(),
    });

    const app = await buildTestServer();
    const response = await app.inject({
      method: 'GET',
      url: `/projects/${PROJECT_ID}/assets/${ASSET_ID}`,
    });

    expect(response.statusCode).toBe(403);
    await app.close();
  });

  it('returns 404 on FileNodeNotFoundError', async () => {
    jest.spyOn(GetAssetContentUseCase.prototype, 'execute').mockResolvedValue({
      success: false,
      error: new FileNodeNotFoundError(ASSET_ID),
    });

    const app = await buildTestServer();
    const response = await app.inject({
      method: 'GET',
      url: `/projects/${PROJECT_ID}/assets/${ASSET_ID}`,
    });

    expect(response.statusCode).toBe(404);
    await app.close();
  });

  it('returns 404 on ContentNotFoundError', async () => {
    jest.spyOn(GetAssetContentUseCase.prototype, 'execute').mockResolvedValue({
      success: false,
      error: new ContentNotFoundError(ASSET_ID),
    });

    const app = await buildTestServer();
    const response = await app.inject({
      method: 'GET',
      url: `/projects/${PROJECT_ID}/assets/${ASSET_ID}`,
    });

    expect(response.statusCode).toBe(404);
    await app.close();
  });

  it('returns 500 for unrecognised error', async () => {
    jest.spyOn(GetAssetContentUseCase.prototype, 'execute').mockResolvedValue({
      success: false,
      error: new Error('storage error') as never,
    });

    const app = await buildTestServer();
    const response = await app.inject({
      method: 'GET',
      url: `/projects/${PROJECT_ID}/assets/${ASSET_ID}`,
    });

    expect(response.statusCode).toBe(500);
    await app.close();
  });
});

describe('GET /projects/:projectId/images/*', () => {
  const successValue = {
    bytes: Buffer.from('PNG_DATA'),
    mimeType: { value: 'image/png' },
    filename: 'diagram.png',
  };

  it('serves an image by path with inline disposition', async () => {
    const spy = jest.spyOn(GetAssetContentByPathUseCase.prototype, 'execute').mockResolvedValue({
      success: true,
      value: successValue as never,
    });

    const app = await buildTestServer();
    const response = await app.inject({
      method: 'GET',
      url: `/projects/${PROJECT_ID}/images/img/diagram.png`,
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('image/png');
    expect(response.headers['content-disposition']).toBe('inline');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['content-security-policy']).toBeUndefined();
    // The wildcard path is forwarded to the use case.
    expect(spy).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'img/diagram.png');
    await app.close();
  });

  it('serves an SVG inline but sandboxed, so opening it directly runs nothing', async () => {
    jest.spyOn(GetAssetContentByPathUseCase.prototype, 'execute').mockResolvedValue({
      success: true,
      value: { bytes: Buffer.from('<svg/>'), mimeType: { value: 'image/svg+xml' }, filename: 'chart.svg' } as never,
    });

    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: `/projects/${PROJECT_ID}/images/chart.svg` });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('image/svg+xml');
    expect(response.headers['content-security-policy']).toBe("sandbox; default-src 'none'; style-src 'unsafe-inline'");
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.body).toBe('<svg/>');
    await app.close();
  });

  it('downloads a file in a format a browser runs as a page instead of showing it', async () => {
    jest.spyOn(GetAssetContentByPathUseCase.prototype, 'execute').mockResolvedValue({
      success: true,
      value: { bytes: Buffer.from('<script>alert(1)</script>'), mimeType: { value: 'text/html' }, filename: 'big.html' } as never,
    });

    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: `/projects/${PROJECT_ID}/images/big.html` });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-disposition']).toMatch(/^attachment; filename="big\.html"/);
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    await app.close();
  });

  it('serves an image whose path is far longer than a named route parameter may be', async () => {
    const spy = jest.spyOn(GetAssetContentByPathUseCase.prototype, 'execute').mockResolvedValue({
      success: true,
      value: successValue as never,
    });
    const longPath = `${'deeply-nested-picture-folder/'.repeat(8)}diagram.png`;

    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: `/projects/${PROJECT_ID}/images/${longPath}` });

    expect(response.statusCode).toBe(200);
    expect(spy).toHaveBeenCalledWith(expect.anything(), expect.anything(), longPath);
    await app.close();
  });

  it('decodes percent-encoded path segments', async () => {
    const spy = jest.spyOn(GetAssetContentByPathUseCase.prototype, 'execute').mockResolvedValue({
      success: true,
      value: successValue as never,
    });

    const app = await buildTestServer();
    await app.inject({ method: 'GET', url: `/projects/${PROJECT_ID}/images/my%20pics/a%2Bb.png` });

    expect(spy).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'my pics/a+b.png');
    await app.close();
  });

  it('returns 404 when the image is not found', async () => {
    jest.spyOn(GetAssetContentByPathUseCase.prototype, 'execute').mockResolvedValue({
      success: false,
      error: new FileNodeNotFoundError('/img/missing.png'),
    });

    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: `/projects/${PROJECT_ID}/images/img/missing.png` });

    expect(response.statusCode).toBe(404);
    await app.close();
  });

  it('returns 403 when the actor is not a member', async () => {
    jest.spyOn(GetAssetContentByPathUseCase.prototype, 'execute').mockResolvedValue({
      success: false,
      error: new PermissionDeniedError(),
    });

    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: `/projects/${PROJECT_ID}/images/diagram.png` });

    expect(response.statusCode).toBe(403);
    await app.close();
  });
});

/** The address a browser asks for: every segment of a project path encoded exactly once. */
function addressOf(path: string): string {
  return `/projects/${PROJECT_ID}/images/${path.split('/').slice(1).map((segment) => encodeURIComponent(segment)).join('/')}`;
}

describe('GET /projects/:projectId/images/* with names that hold URL characters', () => {
  const IMAGE_ID = '550e8400-e29b-41d4-a716-446655440005';

  // The tests above replace the use case; these run the real one.
  beforeEach(() => {
    jest.restoreAllMocks();
  });

  /** A server whose project holds one image, at `path`, served by the real use case. */
  async function serverHolding(path: string) {
    const node = new FileNode(
      FileNodeId.create(IMAGE_ID),
      ProjectId.create(PROJECT_ID),
      FileNodeId.create(PARENT_ID),
      path.slice(path.lastIndexOf('/') + 1),
      FileNodeType.create('file'),
      FilePath.create(path),
    );
    const read = jest.fn().mockResolvedValue(Buffer.from('PNG_DATA'));
    const app = Fastify();
    decorateApp(app, 'repos', {
      ...gitActivity(),
      projectMember: { findByCompositeKey: jest.fn().mockResolvedValue({ role: { value: 'editor' } }) },
      fileNode: { findByProjectId: jest.fn().mockResolvedValue([node]) },
      asset: { findById: jest.fn().mockResolvedValue({ mimeType: { value: 'image/png' } }) },
    });
    decorateApp(app, 'stores', { fileStore: { read } });
    decorateApp(app, 'config', { storage: { maxUploadSizeBytes: 20_971_520 } });
    decorateApp(app, 'fileTreeEventBus', { emit: jest.fn() });
    await app.register(assetsRoutes);
    await app.ready();
    return { app, read };
  }

  it.each(['50%.png', 'a%20b.png', 'a#b.png', 'a?b.png', 'a b.png', 'Übersicht [v2] @2x.png'])(
    'serves %s from the address that encodes its name once',
    async (name) => {
      const { app, read } = await serverHolding(`/pictures/${name}`);

      const response = await app.inject({ method: 'GET', url: addressOf(`/pictures/${name}`) });

      expect(response.statusCode).toBe(200);
      expect(response.body).toBe('PNG_DATA');
      expect(read).toHaveBeenCalledWith(expect.anything(), FilePath.create(`/pictures/${name}`));
      await app.close();
    },
  );

  it('does not serve a file named a%20b.png for a b.png, or the other way round', async () => {
    const { app } = await serverHolding('/pictures/a%20b.png');

    const response = await app.inject({ method: 'GET', url: addressOf('/pictures/a b.png') });

    expect(response.statusCode).toBe(404);
    await app.close();
  });

  it('answers 404, not 500, for a missing image whose name holds a percent sign', async () => {
    const { app } = await serverHolding('/pictures/other.png');

    const response = await app.inject({ method: 'GET', url: `/projects/${PROJECT_ID}/images/50%25.png` });

    expect(response.statusCode).toBe(404);
    expect(JSON.parse(response.body).error.code).toBe('NOT_FOUND');
    await app.close();
  });

  it.each([
    // A bare `%2e%2e/` never reaches the server: URL parsing resolves it like `../`, in a browser as here.
    ['an encoded slash', '..%2Fsecret.png'],
    ['encoded dots and slash', '%2e%2e%2Fsecret.png'],
    ['a double-encoded slash', '..%252Fsecret.png'],
    ['double-encoded dots and slash', '%252e%252e%252Fsecret.png'],
  ])('never climbs out of the folder it was asked about with %s', async (_label, address) => {
    const { app, read } = await serverHolding('/secret.png');

    const response = await app.inject({ method: 'GET', url: `/projects/${PROJECT_ID}/images/pictures/${address}` });

    expect(response.statusCode).toBe(404);
    expect(read).not.toHaveBeenCalled();
    await app.close();
  });
});
