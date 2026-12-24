import { CollaborativeDocumentUnavailableError, FileGoneError, StaleVersionError, ValidationError } from '@asciidocollab/domain';
import { AGENT_HEADERS, MCP_SERVER_HEADERS, FILE_ID, PROJECT_ID, buildAgentV1Server, notInGrant, refusedForRole, type AgentV1Server } from './agent-v1-server';

const FILE_URL = `/agent/v1/projects/${PROJECT_ID}/files/${FILE_ID}`;
const AT = new Date('2026-12-10T10:00:00.000Z');

let server: AgentV1Server;

beforeEach(async () => {
  server = await buildAgentV1Server();
});

afterEach(async () => {
  await server.app.close();
});

const get = (path: string, headers: Record<string, string> = AGENT_HEADERS) => server.app.inject({ method: 'GET', url: `${FILE_URL}${path}`, headers });

describe('GET /agent/v1/projects/:projectId/files/:fileId/changes', () => {
  const change = { by: { displayName: 'Bo', kind: 'person' }, at: AT, lines: { from: 3, to: 4 }, text: { untrusted: true, text: 'new' } };

  it('lists who changed which lines and what they say now, marked as data', async () => {
    server.stubs.readFileChanges.mockResolvedValue({ success: true, value: { from: 5, to: 9, changes: [change] } });
    const response = await get('/changes?since=5');
    expect(response.statusCode).toBe(200);
    expect(response.headers['agent-content-trust']).toBe('untrusted');
    expect(response.headers.etag).toBe('"9"');
    expect(response.json()).toEqual({ from: 5, to: 9, revisions: [{ by: change.by, at: AT.toISOString(), lines: [3, 4], text: change.text }] });
    expect(server.stubs.readFileChanges.mock.calls[0]?.[1]).toMatchObject({ since: 5 });
  });

  it('sends nothing beyond what an agent may know of a change', async () => {
    // What the live side keeps for its own use must not slip through with the rest.
    const leaky = { ...change, removed: 'secret', by: { ...change.by, userId: 'secret' } };
    server.stubs.readFileChanges.mockResolvedValue({ success: true, value: { from: 5, to: 9, changes: [leaky] } });
    const response = await get('/changes?since=5');
    expect(response.body).not.toContain('secret');
  });

  it('answers 304 when the file is still at that version', async () => {
    server.stubs.readFileChanges.mockResolvedValue({ success: true, value: { from: 9, to: 9, changes: [] } });
    const response = await get('/changes?since=9');
    expect([response.statusCode, response.body]).toEqual([304, '']);
  });

  it('answers 410 with the version now when the one given is too old', async () => {
    server.stubs.readFileChanges.mockResolvedValue({ success: false, error: new StaleVersionError(77) });
    const old = await get('/changes?since=5');
    expect(old.statusCode).toBe(410);
    expect(old.json()).toMatchObject({ status: 410, currentVersion: 77, type: expect.stringContaining('version_too_old') });
  });

  it.each(['', '?since=x', '?since=-1', '?since=1.5'])('refuses %p', async (query) => {
    expect(await get(`/changes${query}`)).toMatchObject({ statusCode: 400 });
    expect(server.stubs.readFileChanges).not.toHaveBeenCalled();
  });
});

describe('GET /agent/v1/projects/:projectId/files/:fileId/presence', () => {
  it('lists who is in the file and where, by display name', async () => {
    const value = {
      people: [{ displayName: 'Bo', line: 5 }, { displayName: 'Ann', line: null }],
      agents: [{ agentName: 'Writer', onBehalfOf: 'Ann', activity: 'EDITING', claims: [{ lines: { from: 3, to: 9 }, until: AT }] }],
    };
    server.stubs.listFilePresence.mockResolvedValue({ success: true, value });
    const response = await get('/presence');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      people: [{ displayName: 'Bo', kind: 'person', line: 5 }, { displayName: 'Ann', kind: 'person', line: null }],
      agents: [{ displayName: 'Writer', kind: 'agent', onBehalfOf: 'Ann', activity: 'EDITING', claims: [{ lines: [3, 9], until: AT.toISOString() }] }],
    });
  });
});

describe.each([['/changes?since=5', 'readFileChanges'], ['/presence', 'listFilePresence']] as const)('GET …/files/:fileId%s', (path, stub) => {
  it.each([
    ['a refusal', refusedForRole(), 403, 'refused'],
    ['a file that is not there or not granted', notInGrant(), 404, 'not_found'],
    ['a deleted file the agent works on', { success: false, error: new FileGoneError() }, 410, 'gone'],
    ['a wrong value', { success: false, error: new ValidationError('x') }, 400, 'invalid_request'],
    ['the live side away', { success: false, error: new CollaborativeDocumentUnavailableError() }, 503, 'collaboration_unavailable'],
  ])('maps %s', async (_case, result, status, code) => {
    server.stubs[stub].mockResolvedValue(result);
    const response = await get(path);
    expect(response.statusCode).toBe(status);
    expect(response.json().type).toContain(code);
  });

  it('needs a token', async () => {
    expect(await get(path, MCP_SERVER_HEADERS)).toMatchObject({ statusCode: 401 });
    expect(server.stubs[stub]).not.toHaveBeenCalled();
  });
});
