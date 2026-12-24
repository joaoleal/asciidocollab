import { AgentEditSession, AgentEditSessionId, AgentGrantId, CollaborativeDocumentUnavailableError, FileNodeId, ProjectId, RegionClaimedError, ValidationError } from '@asciidocollab/domain';
import { AGENT_HEADERS, MCP_SERVER_HEADERS, FILE_ID, GRANT_ID, OTHER_PROJECT_ID, PROJECT_ID, buildAgentV1Server, notInGrant, refusedForRole, type AgentV1Server } from './agent-v1-server';

const SESSION_ID = '550e8400-e29b-41d4-a716-446655440081';
const SESSIONS_URL = `/agent/v1/projects/${PROJECT_ID}/edit-sessions`;
const AT = new Date('2026-12-10T10:00:00.000Z');
const OPENING = { files: [FILE_ID], regions: [{ fileId: FILE_ID, lines: [3, 9] }, { fileId: FILE_ID, section: '_intro' }], activity: 'EDITING' };
const NO_CHANGES = { files: 0, overlapping: 0, changes: [] };

let server: AgentV1Server;

beforeEach(async () => {
  server = await buildAgentV1Server();
});

afterEach(async () => {
  await server.app.close();
});

const calls = {
  POST: { stub: 'openEditSession', url: SESSIONS_URL, payload: OPENING },
  PATCH: { stub: 'updateEditSession', url: `${SESSIONS_URL}/${SESSION_ID}`, payload: { activity: 'READING' } },
  DELETE: { stub: 'closeEditSession', url: `${SESSIONS_URL}/${SESSION_ID}`, payload: undefined },
} as const;
type Method = keyof typeof calls;

async function send(method: Method, change: { payload?: object; headers?: Record<string, string> } = {}) {
  const { url } = calls[method];
  return server.app.inject({ method, url, headers: AGENT_HEADERS, payload: calls[method].payload, ...change });
}

async function me() {
  return server.app.inject({ method: 'GET', url: '/agent/v1/me', headers: AGENT_HEADERS });
}

function session(): AgentEditSession {
  return AgentEditSession.open(
    {
      id: AgentEditSessionId.create(SESSION_ID),
      grantId: AgentGrantId.create(GRANT_ID),
      projectId: ProjectId.create(PROJECT_ID),
      fileNodeIds: [FileNodeId.create(FILE_ID)],
      lastSeen: new Map(),
      activity: 'READING',
    },
    AT,
  );
}

describe('the edit session routes', () => {
  it('open a session and say from which version on changes are reported', async () => {
    const value = { id: AgentEditSessionId.create(SESSION_ID), expiresAt: AT, files: [{ fileNodeId: FileNodeId.create(FILE_ID), version: 7 }] };
    server.stubs.openEditSession.mockResolvedValue({ success: true, value });
    const response = await send('POST');
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({ id: SESSION_ID, expiresAt: AT.toISOString(), files: [{ fileId: FILE_ID, version: 7 }] });
    const input = server.stubs.openEditSession.mock.calls[0]?.[1];
    expect(input.projectId.value).toBe(PROJECT_ID);
    expect(input.regions.map((region: { place: object }) => region.place)).toEqual([{ kind: 'lines', from: 3, to: 9 }, { kind: 'section', id: '_intro' }]);
    expect(input.activity).toBe('EDITING');
  });

  it('answer 409 with who holds the region and until when', async () => {
    server.stubs.openEditSession.mockResolvedValue({ success: false, error: new RegionClaimedError(1, { agentName: 'Bot', onBehalfOf: 'Ana', until: AT }) });
    const response = await send('POST');
    expect(response.statusCode).toBe(409);
    expect(response.headers['content-type']).toContain('application/problem+json');
    expect(response.json()).toMatchObject({
      refusal: { reason: 'claimed' },
      index: 1,
      holder: { displayName: 'Bot', kind: 'agent', onBehalfOf: 'Ana' },
      until: AT.toISOString(),
    });
  });

  it('change a session, keeping what the request does not name', async () => {
    server.stubs.updateEditSession.mockResolvedValue({ success: true, value: session() });
    const response = await send('PATCH');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ id: SESSION_ID, activity: 'READING', expiresAt: new Date(AT.getTime() + 600_000).toISOString() });
    expect(server.stubs.updateEditSession.mock.calls[0]?.[1]).toMatchObject({ regions: null, activity: 'READING' });
    await send('PATCH', { payload: { regions: [] } });
    expect(server.stubs.updateEditSession.mock.calls[1]?.[1]).toMatchObject({ regions: [], activity: null });
  });

  it('close a session', async () => {
    server.stubs.closeEditSession.mockResolvedValue({ success: true, value: undefined });
    const response = await send('DELETE');
    expect(response.statusCode).toBe(204);
    expect(response.body).toBe('');
  });

  it.each(['POST', 'PATCH'] as const)('refuse a malformed %s before any work', async (method) => {
    const response = await send(method, { payload: { files: 'x', activity: 'SLEEPING' } });
    expect(response.statusCode).toBe(400);
    expect(server.stubs[calls[method].stub]).not.toHaveBeenCalled();
  });

  describe.each(['POST', 'PATCH', 'DELETE'] as const)('%s', (method) => {
    it.each([
      ['a refusal', refusedForRole(), 403],
      ['what is not there or not granted', notInGrant(), 404],
      ['a wrong value', { success: false, error: new ValidationError('x') }, 400],
      ['the live side away', { success: false, error: new CollaborativeDocumentUnavailableError() }, 503],
    ])('maps %s', async (_case, result, status) => {
      server.stubs[calls[method].stub].mockResolvedValue(result);
      expect(await send(method)).toMatchObject({ statusCode: status });
    });

    it('needs a token', async () => {
      const response = await send(method, { headers: MCP_SERVER_HEADERS });
      expect(response.statusCode).toBe(401);
      expect(server.stubs[calls[method].stub]).not.toHaveBeenCalled();
    });
  });
});

describe('what others changed, with every answer', () => {
  const change = {
    projectId: ProjectId.create(OTHER_PROJECT_ID),
    fileNodeId: FileNodeId.create(FILE_ID),
    path: 'docs/a.adoc',
    gone: false,
    by: { displayName: 'Bo', kind: 'person' },
    at: AT,
    lines: { from: 3, to: 4 },
    overlapsClaim: true,
  };
  const onWire = { projectId: OTHER_PROJECT_ID, fileId: FILE_ID, path: 'docs/a.adoc', gone: false, by: { displayName: 'Bo', kind: 'person' }, at: AT.toISOString(), lines: [3, 4], overlapsClaim: true };
  const reported = { files: 1, overlapping: 1, changes: [change] };

  it('is in the header and the JSON body', async () => {
    server.stubs.reportChanges.mockResolvedValue(reported);
    const response = await me();
    expect(response.statusCode).toBe(200);
    expect(response.headers['agent-changes']).toBe('files=1; overlapping=1');
    expect(response.json()).toMatchObject({ client: { name: 'Writer' }, changes: [onWire] });
    expect(Number(response.headers['content-length'])).toBe(Buffer.byteLength(response.body));
    expect(server.stubs.reportChanges.mock.calls[0]?.[0].principal.grantId.value).toBe(GRANT_ID);
  });

  it('is also with a refusal', async () => {
    server.stubs.reportChanges.mockResolvedValue(reported);
    server.stubs.closeEditSession.mockResolvedValue(refusedForRole());
    const response = await send('DELETE');
    expect(response.statusCode).toBe(403);
    expect(response.headers['content-type']).toContain('application/problem+json');
    expect(response.json()).toMatchObject({ refusal: { reason: 'role' }, changes: [onWire] });
  });

  it('is only in the header of an answer without JSON', async () => {
    server.stubs.reportChanges.mockResolvedValue(reported);
    server.stubs.closeEditSession.mockResolvedValue({ success: true, value: undefined });
    const closed = await send('DELETE');
    expect([closed.statusCode, closed.body, closed.headers['agent-changes']]).toEqual([204, '', 'files=1; overlapping=1']);
    const file = { kind: 'text', id: FileNodeId.create(FILE_ID), path: 'a', mediaType: 'text/asciidoc', version: 5, text: { untrusted: true, text: '{"a":1}' }, lines: { from: 1, to: 1, total: 1 } };
    server.stubs.readFile.mockResolvedValue({ success: true, value: file });
    const read = await server.app.inject({ method: 'GET', url: `/agent/v1/projects/${PROJECT_ID}/files/${FILE_ID}`, headers: AGENT_HEADERS });
    expect([read.body, read.headers['agent-changes']]).toEqual(['{"a":1}', 'files=1; overlapping=1']);
  });

  it('says so when nothing changed, and is left out without an open session', async () => {
    server.stubs.reportChanges.mockResolvedValueOnce(NO_CHANGES);
    const none = await me();
    expect(none.headers['agent-changes']).toBe('files=0; overlapping=0');
    expect(none.json()).toMatchObject({ changes: [] });
    const without = await me();
    expect(without.headers['agent-changes']).toBeUndefined();
    expect(without.json()).not.toHaveProperty('changes');
  });

  it('never fails the answer it goes with', async () => {
    server.stubs.reportChanges.mockRejectedValue(new Error('database away'));
    const response = await me();
    expect(response.statusCode).toBe(200);
    expect(response.headers['agent-changes']).toBeUndefined();
  });

  it('is not looked for when the agent did not sign in or asks too often', async () => {
    await server.app.inject({ method: 'GET', url: '/agent/v1/me' });
    expect(server.stubs.reportChanges).not.toHaveBeenCalled();
    await server.app.close();
    server = await buildAgentV1Server({ perGrant: 1 });
    expect(await me()).toMatchObject({ statusCode: 200 });
    expect(await me()).toMatchObject({ statusCode: 429 });
    expect(server.stubs.reportChanges).toHaveBeenCalledTimes(1);
  });
});
