import {
  AgentGrantId,
  AgentRefusal,
  AgentRefusedError,
  ApplyOutcomeUnknownError,
  BaseVersionRequiredError,
  CollaborativeDocumentUnavailableError,
  DeadlineExceededError,
  EditConflictError,
  GitOperationInProgressError,
  PendingAction,
  PendingActionId,
  ProjectId,
  StaleVersionError,
  TooManyPendingActionsError,
  ValidationError,
} from '@asciidocollab/domain';
import { AGENT_HEADERS, MCP_SERVER_HEADERS, FILE_ID, GRANT_ID, PROJECT_ID, buildAgentV1Server, notInGrant, refusedForRole, type AgentV1Server } from './agent-v1-server';

const ACTION_ID = '550e8400-e29b-41d4-a716-446655440071';
const EDITS_URL = `/agent/v1/projects/${PROJECT_ID}/files/${FILE_ID}/edits`;
const ACTION_URL = `/agent/v1/projects/${PROJECT_ID}/pending-actions/${ACTION_ID}`;
const AT = new Date('2026-12-10T10:00:00.000Z');
const BATCH = { baseVersion: 1_797_800_000_412, mode: 'atomic', edits: [{ anchor: { lines: [3, 4] }, expected: 'old', replacement: 'new' }] };

let server: AgentV1Server;

beforeEach(async () => {
  server = await buildAgentV1Server();
});

afterEach(async () => {
  await server.app.close();
});

async function edit(payload: object, headers: Record<string, string> = AGENT_HEADERS) {
  return server.app.inject({ method: 'POST', url: EDITS_URL, headers, payload });
}

describe('POST /agent/v1/projects/:projectId/files/:fileId/edits', () => {
  it('makes the changes and answers the new version', async () => {
    server.stubs.editFile.mockResolvedValue({ success: true, value: { kind: 'applied', version: 1_797_800_000_500, applied: [0, 1, 2], conflicts: [] } });
    const response = await edit({
      ...BATCH,
      edits: [
        ...BATCH.edits,
        { anchor: { section: '_intro' }, expected: 'a', replacement: '' },
        { anchor: { occurrence: { text: 'teh', n: 2 } }, expected: 'teh', replacement: 'the' },
      ],
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ version: 1_797_800_000_500, applied: [0, 1, 2] });
    expect(response.headers['agent-quota']).toContain('edits=');
    const input = server.stubs.editFile.mock.calls[0]?.[1];
    expect(input).toMatchObject({
      baseVersion: 1_797_800_000_412,
      mode: 'atomic',
      edits: [
        { anchor: { kind: 'lines', from: 3, to: 4 }, expected: 'old', replacement: 'new' },
        { anchor: { kind: 'section', id: '_intro' }, replacement: '' },
        { anchor: { kind: 'occurrence', text: 'teh', n: 2 } },
      ],
    });
    expect([input.projectId.value, input.fileNodeId.value]).toEqual([PROJECT_ID, FILE_ID]);
  });

  it('answers 202 with the pending action when a person must approve', async () => {
    server.stubs.editFile.mockResolvedValue({ success: true, value: { kind: 'pending', pendingActionId: PendingActionId.create(ACTION_ID), conflicts: [] } });
    const response = await edit(BATCH);
    expect(response.statusCode).toBe(202);
    expect(response.json()).toEqual({ pendingActionId: ACTION_ID });
  });

  it('names the holder of a region beside the changes that were made', async () => {
    const conflicts = [{ index: 1, reason: 'claimed', current: null, heldBy: { agentName: 'Bot', onBehalfOf: 'Ana', until: AT } }];
    server.stubs.editFile.mockResolvedValue({ success: true, value: { kind: 'applied', version: 5, applied: [0], conflicts } });
    const response = await edit({ ...BATCH, mode: 'partial' });
    expect(response.json().conflicts).toEqual([
      { index: 1, reason: 'claimed', current: null, holder: { displayName: 'Bot', kind: 'agent', onBehalfOf: 'Ana' }, until: AT.toISOString() },
    ]);
  });

  it('reports what did not fit beside what was done, marked as data', async () => {
    const conflicts = [{ index: 1, reason: 'changed', current: 'theirs', heldBy: null }];
    server.stubs.editFile.mockResolvedValue({ success: true, value: { kind: 'applied', version: 5, applied: [0], conflicts } });
    const response = await edit({ ...BATCH, mode: 'partial' });
    expect(response.json()).toEqual({ version: 5, applied: [0], conflicts: [{ index: 1, reason: 'changed', current: { untrusted: true, text: 'theirs' } }] });
    expect(response.headers['agent-content-trust']).toBe('untrusted');
  });

  it('takes the version from If-Match when the body names none', async () => {
    server.stubs.editFile.mockResolvedValue({ success: true, value: { kind: 'applied', version: 5, applied: [0], conflicts: [] } });
    const { baseVersion, ...rest } = BATCH;
    await edit(rest, { ...AGENT_HEADERS, 'if-match': `"${baseVersion}"` });
    expect(server.stubs.editFile.mock.calls[0]?.[1]).toMatchObject({ baseVersion, mode: 'atomic' });
    await edit(rest, { ...AGENT_HEADERS, 'if-match': '*' });
    expect(server.stubs.editFile.mock.calls[1]?.[1]).toMatchObject({ baseVersion: null });
  });

  it('takes no version from the tag of a read of some lines, which names those lines and not a version', async () => {
    server.stubs.editFile.mockResolvedValue({ success: false, error: new BaseVersionRequiredError() });
    const { baseVersion, ...rest } = BATCH;
    const response = await edit(rest, { ...AGENT_HEADERS, 'if-match': `"${baseVersion};lines=2-3"` });
    expect(response.statusCode).toBe(428);
    expect(server.stubs.editFile.mock.calls[0]?.[1]).toMatchObject({ baseVersion: null });
  });

  it('answers 428 without a version', async () => {
    server.stubs.editFile.mockResolvedValue({ success: false, error: new BaseVersionRequiredError() });
    const { edits } = BATCH;
    const response = await edit({ edits });
    expect(response.statusCode).toBe(428);
    expect(response.json()).toMatchObject({ status: 428, type: expect.stringContaining('base_version_required') });
    expect(server.stubs.editFile.mock.calls[0]?.[1]).toMatchObject({ baseVersion: null });
  });

  it('answers 412 with the current version when the one given is too old', async () => {
    server.stubs.editFile.mockResolvedValue({ success: false, error: new StaleVersionError(77) });
    const response = await edit(BATCH);
    expect(response.statusCode).toBe(412);
    expect(response.json()).toMatchObject({ status: 412, currentVersion: 77, type: expect.stringContaining('version_too_old') });
  });

  it('answers 409 with each change that does not fit', async () => {
    const conflicts = [
      { index: 0, reason: 'changed' as const, current: 'theirs', heldBy: null },
      { index: 1, reason: 'claimed' as const, current: null, heldBy: { agentName: 'Bot', onBehalfOf: 'Ana', until: AT } },
    ];
    server.stubs.editFile.mockResolvedValue({ success: false, error: new EditConflictError(conflicts) });
    const response = await edit(BATCH);
    expect(response.statusCode).toBe(409);
    expect(response.headers['agent-content-trust']).toBe('untrusted');
    expect(response.json().conflicts).toEqual([
      { index: 0, reason: 'changed', current: { untrusted: true, text: 'theirs' } },
      { index: 1, reason: 'claimed', current: null, holder: { displayName: 'Bot', kind: 'agent', onBehalfOf: 'Ana' }, until: AT.toISOString() },
    ]);
  });

  it.each([
    ['a batch over the limit', new AgentRefusedError(AgentRefusal.create('limit')), 413, 'refused'],
    ['too much waiting for approval', new TooManyPendingActionsError({ count: 100, bytes: 1000 }), 422, 'refused'],
    ['a quota used up', new AgentRefusedError(AgentRefusal.create('quota')), 403, 'refused'],
    ['git at work', new GitOperationInProgressError(), 409, 'git_operation_in_progress'],
    ['the live side away', new CollaborativeDocumentUnavailableError(), 503, 'collaboration_unavailable'],
    ['a deadline passed', new DeadlineExceededError(), 503, 'deadline_exceeded'],
    ['an answer lost', new ApplyOutcomeUnknownError(), 504, 'outcome_unknown'],
    ['overlapping changes', new ValidationError('x'), 400, 'invalid_request'],
  ])('maps %s', async (_case, error, status, code) => {
    server.stubs.editFile.mockResolvedValue({ success: false, error });
    const response = await edit(BATCH);
    expect(response.statusCode).toBe(status);
    expect(response.json().type).toContain(code);
  });

  it.each([
    ['no changes', { ...BATCH, edits: [] }],
    ['an unknown mode', { ...BATCH, mode: 'force' }],
    ['a version that is not a number', { ...BATCH, baseVersion: 'latest' }],
    ['an unknown field', { ...BATCH, force: true }],
    ['a change without the text it expects', { ...BATCH, edits: [{ anchor: { lines: [1, 1] }, replacement: 'x' }] }],
  ])('answers 400 for %s, before any work', async (_case, body) => {
    const response = await edit(body);
    expect(response.statusCode).toBe(400);
    expect(server.stubs.editFile).not.toHaveBeenCalled();
  });

  it('answers 413 for a body too large to read', async () => {
    const response = await edit({ ...BATCH, edits: [{ ...BATCH.edits[0], replacement: 'x'.repeat(4 * 1024 * 1024) }] });
    expect(response.statusCode).toBe(413);
    expect(response.json()).toMatchObject({ refusal: { reason: 'limit' } });
  });

  it('refuses with the reason, hides a file outside the grant and needs a token', async () => {
    server.stubs.editFile.mockResolvedValue(refusedForRole());
    const refused = await edit(BATCH);
    expect([refused.statusCode, refused.json().refusal.reason]).toEqual([403, 'role']);
    server.stubs.editFile.mockResolvedValue(notInGrant());
    expect(await edit(BATCH)).toMatchObject({ statusCode: 404 });
    expect(await edit(BATCH, MCP_SERVER_HEADERS)).toMatchObject({ statusCode: 401 });
  });

  it('documents its body', async () => {
    const response = await server.app.inject({ method: 'GET', url: '/agent/v1/openapi.json', headers: AGENT_HEADERS });
    const operation = response.json().paths['/projects/{projectId}/files/{fileId}/edits'].post;
    expect(operation.requestBody.content['application/json'].schema.required).toEqual(['baseVersion', 'edits']);
  });
});

const read = (headers: Record<string, string> = AGENT_HEADERS) => server.app.inject({ method: 'GET', url: ACTION_URL, headers });

describe('GET /agent/v1/projects/:projectId/pending-actions/:actionId', () => {
  it('tells the agent where its request stands', async () => {
    const action = PendingAction.create({
      id: PendingActionId.create(ACTION_ID),
      projectId: ProjectId.create(PROJECT_ID),
      grantId: AgentGrantId.create(GRANT_ID),
      requestedById: null,
      kind: 'OVERSIZE_EDIT',
      payload: { fileNodeId: FILE_ID, edits: [] },
      effects: ['Changes docs/a.adoc'],
      state: 'PENDING',
      decidedById: null,
      decidedAt: null,
      failureReason: null,
      expiresAt: new Date(AT.getTime() + 86_400_000),
      createdAt: AT,
    });
    server.stubs.getPendingAction.mockResolvedValue({ success: true, value: action });
    const response = await read();
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      id: ACTION_ID, kind: 'OVERSIZE_EDIT', state: 'PENDING', failureReason: null, createdAt: AT.toISOString(), expiresAt: '2026-12-11T10:00:00.000Z',
    });
    expect(server.stubs.getPendingAction.mock.calls[0]?.[1].actionId.value).toBe(ACTION_ID);
  });

  it('refuses with the reason, answers 404 for one that is not the agent’s to see and needs a token', async () => {
    server.stubs.getPendingAction.mockResolvedValue(refusedForRole());
    expect(await read()).toMatchObject({ statusCode: 403 });
    server.stubs.getPendingAction.mockResolvedValue(notInGrant());
    expect(await read()).toMatchObject({ statusCode: 404 });
    expect(await read(MCP_SERVER_HEADERS)).toMatchObject({ statusCode: 401 });
  });
});
