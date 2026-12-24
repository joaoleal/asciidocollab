import { Readable } from 'node:stream';
import {
  AgentGrantId,
  AgentRefusal,
  AgentRefusedError,
  BaseVersionRequiredError,
  BinaryVersionMismatchError,
  FileConflictError,
  TextTooLargeToEditError,
  FileNodeId,
  PendingActionId,
  ProjectId,
  StagedAsset,
  StagedAssetId,
  UnsupportedMediaTypeError,
  UploadTooLargeError,
} from '@asciidocollab/domain';
import type { InjectOptions } from 'fastify';
import { AGENT_HEADERS, MCP_SERVER_HEADERS, FILE_ID, GRANT_ID, PROJECT_ID, buildAgentV1Server, notInGrant, refusedForRole, type AgentV1Server } from './agent-v1-server';

const ACTION_ID = '550e8400-e29b-41d4-a716-446655440071';
const STAGED_ID = '550e8400-e29b-41d4-a716-446655440081';
const SHA = 'a'.repeat(64);
const OTHER_SHA = 'b'.repeat(64);
const PNG = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3]);
const UPLOAD_LIMIT = 64;
const AT = new Date('2026-12-10T10:00:00.000Z');

const FILES_URL = `/agent/v1/projects/${PROJECT_ID}/files`;
const FILE_URL = `${FILES_URL}/${FILE_ID}`;
const UPLOADS_URL = `/agent/v1/projects/${PROJECT_ID}/uploads`;
const STAGED_URL = `/agent/v1/projects/${PROJECT_ID}/staged-assets`;

let server: AgentV1Server;

beforeEach(async () => {
  server = await buildAgentV1Server({ uploadMaxBytes: UPLOAD_LIMIT });
});

afterEach(async () => {
  await server.app.close();
});

/** The answer of a write a person must approve first. */
function pending() {
  return { success: true, value: { kind: 'pending', pendingActionId: PendingActionId.create(ACTION_ID) } };
}

/** The answer of a binary write that landed. */
function writtenBinary(path: string) {
  return { success: true, value: { kind: 'applied', value: { fileNodeId: FileNodeId.create(FILE_ID), path, sha256: SHA } } };
}

/** Refused because the project keeps deletes and moves away from agents. */
function refusedBySwitch() {
  return { success: false, error: new AgentRefusedError(AgentRefusal.create('project_switch')) };
}

/** Sends bytes the way an agent uploads a file, with the declared type. */
async function send(options: { url: string; method?: 'POST' | 'PUT'; bytes?: Buffer; type?: string; headers?: Record<string, string> }) {
  const request: InjectOptions = {
    method: options.method ?? 'POST',
    url: options.url,
    headers: { ...AGENT_HEADERS, 'content-type': options.type ?? 'image/png', ...options.headers },
    payload: options.bytes ?? PNG,
  };
  return server.app.inject(request);
}

/** Sends a body without saying how long it is, as a chunked upload does. */
async function sendUnmeasured(url: string, method: 'POST' | 'PUT' = 'POST') {
  return server.app.inject({
    method,
    url,
    headers: { ...AGENT_HEADERS, 'content-type': 'image/png', 'transfer-encoding': 'chunked' },
    payload: Readable.from([PNG]),
  });
}

/** Asks to create a text file. */
async function create(payload: object, headers: Record<string, string> = AGENT_HEADERS) {
  return server.app.inject({ method: 'POST', url: FILES_URL, headers, payload });
}

/** Asks to delete the file. */
async function remove(headers: Record<string, string> = AGENT_HEADERS) {
  return server.app.inject({ method: 'DELETE', url: FILE_URL, headers });
}

/** Asks to move the file. */
async function move(payload: object, headers: Record<string, string> = AGENT_HEADERS) {
  return server.app.inject({ method: 'POST', url: `${FILE_URL}/move`, headers, payload });
}

/** Bytes kept aside, as the store answers them. */
function staged(): StagedAsset {
  return StagedAsset.create({
    id: StagedAssetId.create(STAGED_ID),
    projectId: ProjectId.create(PROJECT_ID),
    grantId: AgentGrantId.create(GRANT_ID),
    mimeType: 'image/png',
    sizeBytes: PNG.length,
    sha256: SHA,
    storageKey: '550e8400-e29b-41d4-a716-446655440091',
    expiresAt: new Date(AT.getTime() + 86_400_000),
    createdAt: AT,
  });
}

/** The status of an answer, once it came. */
async function statusOf(answer: Promise<{ statusCode: number }>): Promise<number> {
  const response = await answer;
  return response.statusCode;
}

/** The refusal reason of an answer, once it came. */
async function refusalOf(answer: Promise<{ json: () => { refusal: { reason: string } } }>): Promise<string> {
  const response = await answer;
  return response.json().refusal.reason;
}

describe('POST /agent/v1/projects/:projectId/files', () => {
  it('creates the text file and answers where it is', async () => {
    server.stubs.createFile.mockResolvedValue({
      success: true,
      value: { kind: 'applied', value: { fileNodeId: FileNodeId.create(FILE_ID), path: 'docs/new.adoc' } },
    });
    const response = await create({ path: 'docs/new.adoc', content: '= New\n' });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({ id: FILE_ID, path: 'docs/new.adoc', version: null });
    const input = server.stubs.createFile.mock.calls[0]?.[1];
    expect(input).toMatchObject({ path: 'docs/new.adoc', content: '= New\n' });
    expect(input.projectId.value).toBe(PROJECT_ID);
    expect(server.stubs.createFile.mock.calls[0]?.[0].principal.grantId.value).toBe(GRANT_ID);
    expect(response.headers['ratelimit-policy']).toContain('"grant-write"');
  });

  it('answers 202 with the pending action when a person must approve', async () => {
    server.stubs.createFile.mockResolvedValue(pending());
    const response = await create({ path: 'docs/new.adoc', content: '' });
    expect(response.statusCode).toBe(202);
    expect(response.json()).toEqual({ pendingActionId: ACTION_ID });
  });

  it('refuses a body without the text', async () => {
    const response = await create({ path: 'docs/new.adoc' });
    expect(response.statusCode).toBe(400);
    expect(server.stubs.createFile).not.toHaveBeenCalled();
  });

  it('refuses a body larger than the instance upload limit before the file is looked at', async () => {
    const response = await create({ path: 'docs/new.adoc', content: 'x'.repeat(UPLOAD_LIMIT * 2) });
    expect(response.statusCode).toBe(413);
    expect(response.json().refusal.reason).toBe('limit');
    expect(server.stubs.createFile).not.toHaveBeenCalled();
  });

  it('says that text too large to be edited can be uploaded as a plain file', async () => {
    server.stubs.createFile.mockResolvedValue({ success: false, error: new TextTooLargeToEditError(4_194_304) });
    const response = await create({ path: 'docs/data.csv', content: 'a,b' });
    expect(response.statusCode).toBe(413);
    expect(response.json().refusal).toEqual({
      reason: 'limit',
      detail: 'Text of this format can be edited up to 4194304 bytes. Upload the file as text/plain instead: it is stored as a plain file that nobody can edit here.',
    });
  });

  it('answers 409 when a file is already there', async () => {
    server.stubs.createFile.mockResolvedValue({ success: false, error: new FileConflictError('taken', FILE_ID) });
    const response = await create({ path: 'docs/new.adoc', content: '' });
    expect(response.statusCode).toBe(409);
    expect(response.json().type).toContain('file_conflict');
  });

  it('answers 403 when the role does not let the agent create files', async () => {
    server.stubs.createFile.mockResolvedValue(refusedForRole());
    const response = await create({ path: 'docs/new.adoc', content: '' });
    expect(response.statusCode).toBe(403);
    expect(response.json().refusal.reason).toBe('role');
  });

  it('answers 404 for a path outside the grant, as for a missing project', async () => {
    server.stubs.createFile.mockResolvedValue(notInGrant());
    const response = await create({ path: 'secret/new.adoc', content: '' });
    expect(response.statusCode).toBe(404);
    expect(response.json().type).toContain('not_found');
  });

  it('answers 401 without an access token', async () => {
    const response = await create({ path: 'docs/new.adoc', content: '' }, MCP_SERVER_HEADERS);
    expect(response.statusCode).toBe(401);
    expect(server.stubs.createFile).not.toHaveBeenCalled();
  });
});

describe('POST /agent/v1/projects/:projectId/uploads', () => {
  const url = `${UPLOADS_URL}?path=${encodeURIComponent('docs/images/logo.png')}`;

  it('uploads the bytes as declared and answers their version', async () => {
    server.stubs.uploadFile.mockResolvedValue(writtenBinary('docs/images/logo.png'));
    const response = await send({ url, type: 'image/png; charset=binary' });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({ id: FILE_ID, path: 'docs/images/logo.png', version: `sha256:${SHA}` });
    expect(response.headers.etag).toBe(`"sha256:${SHA}"`);
    const input = server.stubs.uploadFile.mock.calls[0]?.[1];
    expect(input).toMatchObject({ path: 'docs/images/logo.png', mediaType: 'image/png; charset=binary' });
    expect(Buffer.compare(input.bytes, PNG)).toBe(0);
    expect(input.projectId.value).toBe(PROJECT_ID);
    expect(response.headers['ratelimit-policy']).toContain('"grant-upload"');
  });

  it('answers 202 with the pending action when a person must approve', async () => {
    server.stubs.uploadFile.mockResolvedValue(pending());
    const response = await send({ url });
    expect(response.statusCode).toBe(202);
    expect(response.json()).toEqual({ pendingActionId: ACTION_ID });
  });

  it('answers 415 naming why the bytes were refused', async () => {
    const reasons = ['The content is text/html, not image/png'];
    server.stubs.uploadFile.mockResolvedValue({ success: false, error: new UnsupportedMediaTypeError(reasons) });
    const response = await send({ url, bytes: Buffer.from('<html><script>1</script></html>') });
    expect(response.statusCode).toBe(415);
    expect(response.headers['content-type']).toContain('application/problem+json');
    expect(response.json()).toMatchObject({ type: expect.stringContaining('unsupported_media_type'), reasons });
  });

  it('answers 413 when the use case finds the file too large', async () => {
    server.stubs.uploadFile.mockResolvedValue({ success: false, error: new UploadTooLargeError(UPLOAD_LIMIT) });
    const response = await send({ url });
    expect(response.statusCode).toBe(413);
    expect(response.json().refusal.reason).toBe('limit');
  });

  it('refuses a Content-Length over the instance limit before reading the body', async () => {
    const response = await send({ url, bytes: Buffer.alloc(UPLOAD_LIMIT + 1, 1) });
    expect(response.statusCode).toBe(413);
    expect(response.json().refusal.reason).toBe('limit');
    expect(server.stubs.uploadFile).not.toHaveBeenCalled();
  });

  it('accepts a file of exactly the instance limit', async () => {
    server.stubs.uploadFile.mockResolvedValue(writtenBinary('docs/images/logo.png'));
    const response = await send({ url, bytes: Buffer.alloc(UPLOAD_LIMIT, 1) });
    expect(response.statusCode).toBe(201);
  });

  it('answers 411 to a body sent without a Content-Length', async () => {
    const response = await sendUnmeasured(url);
    expect(response.statusCode).toBe(411);
    expect(response.json().type).toContain('length_required');
    expect(server.stubs.uploadFile).not.toHaveBeenCalled();
  });

  it('refuses an upload that names no path', async () => {
    const response = await send({ url: UPLOADS_URL });
    expect(response.statusCode).toBe(400);
    expect(server.stubs.uploadFile).not.toHaveBeenCalled();
  });

  it('answers 403 when the role does not let the agent create files', async () => {
    server.stubs.uploadFile.mockResolvedValue(refusedForRole());
    expect(await statusOf(send({ url }))).toBe(403);
  });

  it('answers 404 for a path outside the grant', async () => {
    server.stubs.uploadFile.mockResolvedValue(notInGrant());
    const response = await send({ url });
    expect(response.statusCode).toBe(404);
    expect(response.json().type).toContain('not_found');
  });

  it('answers 401 without an access token, before reading the body', async () => {
    const response = await server.app.inject({ method: 'POST', url, headers: { ...MCP_SERVER_HEADERS, 'content-type': 'image/png' }, payload: PNG });
    expect(response.statusCode).toBe(401);
    expect(server.stubs.uploadFile).not.toHaveBeenCalled();
  });
});

describe('PUT /agent/v1/projects/:projectId/files/:fileId/content', () => {
  const url = `${FILE_URL}/content`;

  it('replaces the bytes against the version the agent read', async () => {
    server.stubs.replaceBinary.mockResolvedValue(writtenBinary('docs/images/logo.png'));
    const response = await send({ url, method: 'PUT', headers: { 'if-match': `"sha256:${OTHER_SHA}"` } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ id: FILE_ID, path: 'docs/images/logo.png', version: `sha256:${SHA}` });
    expect(response.headers.etag).toBe(`"sha256:${SHA}"`);
    const input = server.stubs.replaceBinary.mock.calls[0]?.[1];
    expect(input).toMatchObject({ ifMatch: `sha256:${OTHER_SHA}`, mediaType: 'image/png' });
    expect([input.projectId.value, input.fileNodeId.value]).toEqual([PROJECT_ID, FILE_ID]);
    expect(Buffer.compare(input.bytes, PNG)).toBe(0);
    expect(response.headers['ratelimit-policy']).toContain('"grant-upload"');
  });

  it('passes no version when the request names none, and answers 428', async () => {
    server.stubs.replaceBinary.mockResolvedValue({ success: false, error: new BaseVersionRequiredError() });
    const response = await send({ url, method: 'PUT' });
    expect(server.stubs.replaceBinary.mock.calls[0]?.[1].ifMatch).toBeNull();
    expect(response.statusCode).toBe(428);
    expect(response.json().type).toContain('base_version_required');
  });

  it('answers 412 with the version the file is at now', async () => {
    server.stubs.replaceBinary.mockResolvedValue({ success: false, error: new BinaryVersionMismatchError(`sha256:${SHA}`) });
    const response = await send({ url, method: 'PUT', headers: { 'if-match': `"sha256:${OTHER_SHA}"` } });
    expect(response.statusCode).toBe(412);
    expect(response.json()).toMatchObject({ type: expect.stringContaining('version_too_old'), currentVersion: `sha256:${SHA}` });
  });

  it('answers 202 with the pending action when a person must approve', async () => {
    server.stubs.replaceBinary.mockResolvedValue(pending());
    const response = await send({ url, method: 'PUT', headers: { 'if-match': `"sha256:${SHA}"` } });
    expect(response.statusCode).toBe(202);
    expect(response.json()).toEqual({ pendingActionId: ACTION_ID });
  });

  it('answers 403 when the project keeps replacements away from agents', async () => {
    server.stubs.replaceBinary.mockResolvedValue(refusedBySwitch());
    const response = await send({ url, method: 'PUT', headers: { 'if-match': `"sha256:${SHA}"` } });
    expect(response.statusCode).toBe(403);
    expect(response.json().refusal.reason).toBe('project_switch');
  });

  it('answers 415 naming why the new bytes were refused', async () => {
    server.stubs.replaceBinary.mockResolvedValue({ success: false, error: new UnsupportedMediaTypeError(['The SVG has a script element']) });
    const response = await send({ url, method: 'PUT', type: 'image/svg+xml', headers: { 'if-match': `"sha256:${SHA}"` } });
    expect(response.statusCode).toBe(415);
    expect(response.json().reasons).toEqual(['The SVG has a script element']);
  });

  it('answers 411 to new bytes sent without a Content-Length', async () => {
    const response = await sendUnmeasured(url, 'PUT');
    expect(response.statusCode).toBe(411);
    expect(server.stubs.replaceBinary).not.toHaveBeenCalled();
  });

  it('answers 404 for a file outside the grant', async () => {
    server.stubs.replaceBinary.mockResolvedValue(notInGrant());
    expect(await statusOf(send({ url, method: 'PUT', headers: { 'if-match': `"sha256:${SHA}"` } }))).toBe(404);
  });

  it('answers 401 without an access token', async () => {
    const response = await server.app.inject({ method: 'PUT', url, headers: { ...MCP_SERVER_HEADERS, 'content-type': 'image/png' }, payload: PNG });
    expect(response.statusCode).toBe(401);
  });
});

describe('POST /agent/v1/projects/:projectId/staged-assets', () => {
  it('keeps the bytes aside and answers the id a suggestion names', async () => {
    server.stubs.stageAsset.mockResolvedValue({ success: true, value: staged() });
    const response = await send({ url: STAGED_URL });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({
      id: STAGED_ID,
      mediaType: 'image/png',
      size: PNG.length,
      version: `sha256:${SHA}`,
      expiresAt: '2026-12-11T10:00:00.000Z',
    });
    const input = server.stubs.stageAsset.mock.calls[0]?.[1];
    expect(input).toMatchObject({ mediaType: 'image/png' });
    expect(input.projectId.value).toBe(PROJECT_ID);
    expect(Buffer.compare(input.bytes, PNG)).toBe(0);
  });

  it('answers 415 naming why the bytes were refused', async () => {
    server.stubs.stageAsset.mockResolvedValue({ success: false, error: new UnsupportedMediaTypeError(['The SVG has an event handler attribute']) });
    const response = await send({ url: STAGED_URL, type: 'image/svg+xml' });
    expect(response.statusCode).toBe(415);
    expect(response.json().reasons).toEqual(['The SVG has an event handler attribute']);
  });

  it('refuses a Content-Length over the instance limit before reading the body', async () => {
    const response = await send({ url: STAGED_URL, bytes: Buffer.alloc(UPLOAD_LIMIT + 1, 1) });
    expect(response.statusCode).toBe(413);
    expect(server.stubs.stageAsset).not.toHaveBeenCalled();
  });

  it('answers 411 to a body sent without a Content-Length', async () => {
    expect(await statusOf(sendUnmeasured(STAGED_URL))).toBe(411);
    expect(server.stubs.stageAsset).not.toHaveBeenCalled();
  });

  it('answers 403 without review:write', async () => {
    server.stubs.stageAsset.mockResolvedValue({ success: false, error: new AgentRefusedError(AgentRefusal.create('scope')) });
    const response = await send({ url: STAGED_URL });
    expect(response.statusCode).toBe(403);
    expect(response.json().refusal.reason).toBe('scope');
  });

  it('answers 404 for a project outside the grant', async () => {
    server.stubs.stageAsset.mockResolvedValue(notInGrant());
    expect(await statusOf(send({ url: STAGED_URL }))).toBe(404);
  });

  it('answers 401 without an access token', async () => {
    const response = await server.app.inject({ method: 'POST', url: STAGED_URL, headers: { ...MCP_SERVER_HEADERS, 'content-type': 'image/png' }, payload: PNG });
    expect(response.statusCode).toBe(401);
  });
});

describe('DELETE /agent/v1/projects/:projectId/files/:fileId', () => {
  it('deletes the file and answers 204', async () => {
    server.stubs.deleteFile.mockResolvedValue({ success: true, value: { kind: 'applied', value: { fileNodeId: FileNodeId.create(FILE_ID) } } });
    const response = await remove();
    expect(response.statusCode).toBe(204);
    expect(response.body).toBe('');
    const input = server.stubs.deleteFile.mock.calls[0]?.[1];
    expect([input.projectId.value, input.fileNodeId.value]).toEqual([PROJECT_ID, FILE_ID]);
    expect(response.headers['ratelimit-policy']).toContain('"grant-write"');
  });

  it('answers 202 with the pending action when the project wants approval', async () => {
    server.stubs.deleteFile.mockResolvedValue(pending());
    const response = await remove();
    expect(response.statusCode).toBe(202);
    expect(response.json()).toEqual({ pendingActionId: ACTION_ID });
  });

  it('answers 403 when the project keeps deletes away from agents', async () => {
    server.stubs.deleteFile.mockResolvedValue(refusedBySwitch());
    const response = await remove();
    expect(response.statusCode).toBe(403);
    expect(response.json().refusal.reason).toBe('project_switch');
  });

  it('answers 404 for a file outside the grant', async () => {
    server.stubs.deleteFile.mockResolvedValue(notInGrant());
    const response = await remove();
    expect(response.statusCode).toBe(404);
    expect(response.json().type).toContain('not_found');
  });

  it('answers 401 without an access token', async () => {
    expect(await statusOf(remove(MCP_SERVER_HEADERS))).toBe(401);
    expect(server.stubs.deleteFile).not.toHaveBeenCalled();
  });
});

describe('POST /agent/v1/projects/:projectId/files/:fileId/move', () => {
  it('moves the file and answers where it is now', async () => {
    server.stubs.moveFile.mockResolvedValue({
      success: true,
      value: {
        kind: 'applied',
        value: { fileNodeId: FileNodeId.create(FILE_ID), path: 'docs/b/new.adoc', referenceWarnings: ['index.adoc names it through an attribute'] },
      },
    });
    const response = await move({ newPath: 'docs/b/new.adoc' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ id: FILE_ID, path: 'docs/b/new.adoc', referenceWarnings: ['index.adoc names it through an attribute'] });
    const input = server.stubs.moveFile.mock.calls[0]?.[1];
    expect(input.newPath).toBe('docs/b/new.adoc');
    expect([input.projectId.value, input.fileNodeId.value]).toEqual([PROJECT_ID, FILE_ID]);
    expect(response.headers['ratelimit-policy']).toContain('"grant-write"');
  });

  it('answers 202 with the pending action when the project wants approval', async () => {
    server.stubs.moveFile.mockResolvedValue(pending());
    const response = await move({ newPath: 'docs/b/new.adoc' });
    expect(response.statusCode).toBe(202);
    expect(response.json()).toEqual({ pendingActionId: ACTION_ID });
  });

  it('refuses a body without the new path', async () => {
    const response = await move({});
    expect(response.statusCode).toBe(400);
    expect(server.stubs.moveFile).not.toHaveBeenCalled();
  });

  it('answers 409 when a file is already at the new path', async () => {
    server.stubs.moveFile.mockResolvedValue({ success: false, error: new FileConflictError('taken', FILE_ID) });
    expect(await statusOf(move({ newPath: 'docs/b/new.adoc' }))).toBe(409);
  });

  it('answers 403 when the project keeps moves away from agents', async () => {
    server.stubs.moveFile.mockResolvedValue(refusedBySwitch());
    expect(await refusalOf(move({ newPath: 'docs/b/new.adoc' }))).toBe('project_switch');
  });

  it('answers 404 for a new path outside the grant, as for a missing file', async () => {
    server.stubs.moveFile.mockResolvedValue(notInGrant());
    const response = await move({ newPath: 'secret/new.adoc' });
    expect(response.statusCode).toBe(404);
    expect(response.json().type).toContain('not_found');
  });

  it('answers 401 without an access token', async () => {
    expect(await statusOf(move({ newPath: 'docs/b/new.adoc' }, MCP_SERVER_HEADERS))).toBe(401);
  });
});
