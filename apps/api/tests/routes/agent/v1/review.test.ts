import {
  AgentRefusal,
  AgentRefusedError,
  AnchorsChangedError,
  BinaryVersionMismatchError,
  CollaborativeDocumentUnavailableError,
  DocumentId,
  FileConflictError,
  FileNodeId,
  ProjectId,
  Proposal,
  ProposalId,
  ReviewAnchor,
  ReviewComment,
  ReviewCommentId,
  ReviewOperationInvalidError,
  Timestamps,
  ValidationError,
} from '@asciidocollab/domain';
import { AGENT_HEADERS, MCP_SERVER_HEADERS, FILE_ID, PROJECT_ID, buildAgentV1Server, notInGrant, refusedForRole, type AgentV1Server } from './agent-v1-server';
// The real listing over the domain's own stores, which deleting a file changes the way the database does.
import * as domain from '../../../../../../packages/domain/src';
import { peopleWorld } from '../../../../../../packages/domain/tests/use-cases/review/people-world';
import { makeSuggestion } from '../../../../../../packages/domain/tests/use-cases/review/suggestion-factory';
import { GRANT, NOW, PROJECT, USER } from '../../../../../../packages/domain/tests/use-cases/agent/agent-read-world';

const SUGGESTION_ID = '550e8400-e29b-41d4-a716-446655440061';
const PROPOSAL_ID = '550e8400-e29b-41d4-a716-446655440062';
const THREAD_ID = '550e8400-e29b-41d4-a716-446655440063';
const BASE = `/agent/v1/projects/${PROJECT_ID}`;
const AT = new Date('2026-12-10T10:00:00.000Z');

const SUGGESTION = { fileId: FILE_ID, anchor: { lines: [3, 4] }, expected: 'old', op: 'REPLACE', text: 'new' };
const PROPOSAL = { title: 'Clearer', rationale: 'It read badly.', suggestions: [SUGGESTION] };

/** Every review write with a valid body and the use case behind it. */
const WRITES = [
  ['a proposal', 'createProposal', `${BASE}/proposals`, PROPOSAL],
  ['a replacement', 'replaceSuggestion', `${BASE}/suggestions/${SUGGESTION_ID}/replace`, SUGGESTION],
  ['a withdrawal', 'withdrawSuggestions', `${BASE}/suggestions/withdraw`, { ids: [SUGGESTION_ID] }],
] as const;

/** A suggestion as the use cases return it. */
function stored(): ReviewComment {
  return new ReviewComment(
    ReviewCommentId.create(SUGGESTION_ID),
    ProjectId.create(PROJECT_ID),
    DocumentId.create('550e8400-e29b-41d4-a716-446655440064'),
    null,
    'suggestion',
    '',
    null,
    null,
    null,
    null,
    null,
    null,
    new ReviewAnchor(new Uint8Array([1]), { prefix: '', exact: 'old', suffix: '' }, 3, null),
    new Timestamps(AT, AT),
    {
      operation: 'REPLACE',
      text: 'new',
      assetId: null,
      targetPath: null,
      targetFileNodeId: null,
      baseAssetSha256: null,
      outcome: 'OPEN',
      rejectReason: null,
      proposalId: ProposalId.create(PROPOSAL_ID),
      grantId: null,
      answersThreadId: null,
      requestedById: null,
    },
  );
}

const STORED_DTO = { id: SUGGESTION_ID, op: 'REPLACE', line: 3, expected: { untrusted: true, text: 'old' }, updatedAt: AT.toISOString() };

let server: AgentV1Server;

beforeEach(async () => {
  server = await buildAgentV1Server();
});

afterEach(async () => {
  await server.app.close();
});

async function post(url: string, payload: object, headers: Record<string, string> = AGENT_HEADERS) {
  return server.app.inject({ method: 'POST', url, headers, payload });
}

describe('POST /agent/v1/projects/:projectId/proposals', () => {
  it('stores a proposal and names its suggestions', async () => {
    const proposal = Proposal.create({
      id: ProposalId.create(PROPOSAL_ID),
      projectId: ProjectId.create(PROJECT_ID),
      grantId: null,
      authorUserId: null,
      title: 'Clearer',
      rationale: 'It read badly.',
      answersThreadId: null,
      requestedById: null,
      createdAt: AT,
    });
    server.stubs.createProposal.mockResolvedValue({ success: true, value: { proposal, suggestions: [stored()] } });
    const anchored = [
      SUGGESTION,
      { ...SUGGESTION, anchor: { section: '_intro' }, op: 'DELETE', text: undefined, rationale: 'Not needed.' },
      { ...SUGGESTION, anchor: { occurrence: { text: 'old', n: 2 } }, op: 'INSERT' },
    ];
    const response = await post(`${BASE}/proposals`, { ...PROPOSAL, answersThreadId: THREAD_ID, suggestions: anchored });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({ proposalId: PROPOSAL_ID, suggestions: [STORED_DTO] });
    expect(response.headers['agent-content-trust']).toBe('untrusted');
    expect(response.headers['agent-quota']).toContain('open-suggestions=16');
    const input = server.stubs.createProposal.mock.calls[0]?.[1];
    expect(input).toMatchObject({
      title: 'Clearer',
      rationale: 'It read badly.',
      changes: [
        { anchor: { kind: 'lines', from: 3, to: 4 }, expected: 'old', operation: 'REPLACE', text: 'new', rationale: null },
        { anchor: { kind: 'section', id: '_intro' }, operation: 'DELETE', text: null, rationale: 'Not needed.' },
        { anchor: { kind: 'occurrence', text: 'old', n: 2 }, operation: 'INSERT' },
      ],
    });
    expect([input.projectId.value, input.answersThreadId.value, input.changes[0].fileNodeId.value]).toEqual([PROJECT_ID, THREAD_ID, FILE_ID]);
  });

  it('takes new files, new binary files and new bytes for one, and tells the agent what each became', async () => {
    const staged = '550e8400-e29b-41d4-a716-446655440065';
    const created = new ReviewComment(
      ReviewCommentId.create(SUGGESTION_ID), ProjectId.create(PROJECT_ID), null, null, 'suggestion', '', null, null, null, null, null, null, null,
      new Timestamps(AT, AT),
      {
        operation: 'CREATE_FILE', text: '= Appendix\n', assetId: null, targetPath: 'appendix.adoc', targetFileNodeId: null, baseAssetSha256: null,
        outcome: 'OPEN', rejectReason: null, proposalId: ProposalId.create(PROPOSAL_ID), grantId: null, answersThreadId: null, requestedById: null,
      },
    );
    const proposal = Proposal.create({
      id: ProposalId.create(PROPOSAL_ID), projectId: ProjectId.create(PROJECT_ID), grantId: null, authorUserId: null, title: 'Pictures',
      rationale: 'Clearer.', answersThreadId: null, requestedById: null, createdAt: AT,
    });
    server.stubs.createProposal.mockResolvedValue({ success: true, value: { proposal, suggestions: [created] } });
    const response = await post(`${BASE}/proposals`, {
      ...PROPOSAL,
      suggestions: [
        { op: 'CREATE_FILE', path: 'appendix.adoc', text: '= Appendix\n' },
        { op: 'ADD_BINARY', path: 'images/diagram.png', stagedAssetId: staged, rationale: 'A diagram.' },
        { op: 'REPLACE_BINARY', fileId: FILE_ID, stagedAssetId: staged, baseSha256: 'a'.repeat(64) },
      ],
    });
    expect(response.statusCode).toBe(201);
    expect(response.json().suggestions).toEqual([
      { id: SUGGESTION_ID, op: 'CREATE_FILE', line: null, expected: { untrusted: true, text: '' }, updatedAt: AT.toISOString() },
    ]);
    const [, { changes }] = server.stubs.createProposal.mock.calls[0] ?? [];
    expect(changes).toMatchObject([
      { operation: 'CREATE_FILE', path: 'appendix.adoc', text: '= Appendix\n', rationale: null },
      { operation: 'ADD_BINARY', path: 'images/diagram.png', rationale: 'A diagram.' },
      { operation: 'REPLACE_BINARY', baseSha256: 'a'.repeat(64), rationale: null },
    ]);
    expect([changes[1].stagedAssetId.value, changes[2].stagedAssetId.value, changes[2].fileNodeId.value]).toEqual([staged, staged, FILE_ID]);
  });

  it('answers 409 for a new file at a taken path and 412 with the version there is for a replacement made against another', async () => {
    const body = { ...PROPOSAL, suggestions: [{ op: 'CREATE_FILE', path: 'appendix.adoc', text: 'x' }] };
    server.stubs.createProposal
      .mockResolvedValueOnce({ success: false, error: new FileConflictError('taken') })
      .mockResolvedValueOnce({ success: false, error: new BinaryVersionMismatchError(`sha256:${'b'.repeat(64)}`) });
    const taken = await post(`${BASE}/proposals`, body);
    const moved = await post(`${BASE}/proposals`, body);
    expect([taken.statusCode, taken.json().type]).toEqual([409, expect.stringMatching(/file_conflict$/)]);
    expect([moved.statusCode, moved.json().currentVersion]).toEqual([412, `sha256:${'b'.repeat(64)}`]);
  });

  it.each([
    ['no title', { ...PROPOSAL, title: '' }],
    ['no suggestions', { ...PROPOSAL, suggestions: [] }],
    ['an unknown field', { ...PROPOSAL, accept: true }],
    ['an anchor of two kinds', { ...PROPOSAL, suggestions: [{ ...SUGGESTION, anchor: { lines: [1, 2], section: 'a' } }] }],
    ['a change to a whole file', { ...PROPOSAL, suggestions: [{ ...SUGGESTION, op: 'CREATE_FILE' }] }],
    ['a staged file', { ...PROPOSAL, suggestions: [{ ...SUGGESTION, stagedAssetId: THREAD_ID }] }],
    ['a staged file that is no id of ours', { ...PROPOSAL, suggestions: [{ op: 'ADD_BINARY', path: 'a.png', stagedAssetId: '550e8400-e29b-11d4-a716-446655440065' }] }],
    ['a digest that is not one', { ...PROPOSAL, suggestions: [{ op: 'REPLACE_BINARY', fileId: FILE_ID, stagedAssetId: THREAD_ID, baseSha256: 'sha256:x' }] }],
  ])('answers 400 for %s', async (_case, body) => {
    const response = await post(`${BASE}/proposals`, body);
    expect(response.statusCode).toBe(400);
    expect(response.headers['content-type']).toContain('application/problem+json');
    expect(server.stubs.createProposal).not.toHaveBeenCalled();
  });
});

describe('POST /agent/v1/projects/:projectId/suggestions/:suggestionId/replace', () => {
  it('puts the corrected change in place', async () => {
    server.stubs.replaceSuggestion.mockResolvedValue({ success: true, value: [stored()] });
    const response = await post(`${BASE}/suggestions/${SUGGESTION_ID}/replace`, SUGGESTION);
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({ suggestions: [STORED_DTO] });
    const input = server.stubs.replaceSuggestion.mock.calls[0]?.[1];
    expect([input.projectId.value, input.suggestionId.value, input.change.expected]).toEqual([PROJECT_ID, SUGGESTION_ID, 'old']);
  });

  it('answers 409 when the suggestion is not outdated and 400 for a malformed change', async () => {
    server.stubs.replaceSuggestion.mockResolvedValue({ success: false, error: new ReviewOperationInvalidError('only an outdated suggestion') });
    const open = await post(`${BASE}/suggestions/${SUGGESTION_ID}/replace`, SUGGESTION);
    expect([open.statusCode, open.json().type]).toEqual([409, expect.stringMatching(/state_conflict$/)]);
    const malformed = await post(`${BASE}/suggestions/${SUGGESTION_ID}/replace`, { op: 'REPLACE' });
    expect(malformed.statusCode).toBe(400);
  });

  it('answers 400 for a whole file: an outdated suggestion is corrected with a change of text', async () => {
    const response = await post(`${BASE}/suggestions/${SUGGESTION_ID}/replace`, { op: 'CREATE_FILE', path: 'a.adoc', text: 'x' });
    expect(response.statusCode).toBe(400);
    expect(server.stubs.replaceSuggestion).not.toHaveBeenCalled();
  });
});

describe('POST /agent/v1/projects/:projectId/suggestions/withdraw', () => {
  it('says what was taken back and what was not', async () => {
    const [withdrawn, skipped] = [ReviewCommentId.create(SUGGESTION_ID), ReviewCommentId.create(THREAD_ID)];
    server.stubs.withdrawSuggestions.mockResolvedValue({ success: true, value: { withdrawn: [withdrawn], skipped: [skipped] } });
    const response = await post(`${BASE}/suggestions/withdraw`, { ids: [SUGGESTION_ID, THREAD_ID] });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ withdrawn: [SUGGESTION_ID], skipped: [THREAD_ID] });
  });

  it('answers 400 for an empty list', async () => {
    const response = await post(`${BASE}/suggestions/withdraw`, { ids: [] });
    expect(response.statusCode).toBe(400);
  });
});

describe.each(WRITES)('%s', (_name, useCase, url, body) => {
  it('answers 404 outside the grant, 403 for a role that may not and for a reached quota, 503 while collab is away', async () => {
    const quota = new AgentRefusedError(AgentRefusal.create('quota', 'This agent may have 20 open suggestions in a project; it was paused.'));
    server.stubs[useCase]
      .mockResolvedValueOnce(notInGrant())
      .mockResolvedValueOnce(refusedForRole())
      .mockResolvedValueOnce({ success: false, error: quota })
      .mockResolvedValueOnce({ success: false, error: new CollaborativeDocumentUnavailableError() });
    const responses = [];
    for (let index = 0; index < 4; index += 1) responses.push(await post(url, body));
    expect(responses.map(({ statusCode }) => statusCode)).toEqual([404, 403, 403, 503]);
    expect(responses[2].json().refusal).toEqual({ reason: 'quota', detail: expect.stringContaining('paused') });
  });

  it('answers 409 with the text now there, marked as data, when a change no longer fits', async () => {
    const error = new AnchorsChangedError([{ index: 1, current: 'odd' }, { index: 2, current: null }]);
    server.stubs[useCase].mockResolvedValue({ success: false, error });
    const response = await post(url, body);
    expect(response.statusCode).toBe(409);
    expect(response.headers['agent-content-trust']).toBe('untrusted');
    expect(response.json().conflicts).toEqual([{ index: 1, reason: 'changed', current: { untrusted: true, text: 'odd' } }, { index: 2, reason: 'changed', current: null }]);
  });

  it('answers 401 without a token and 400 for a value the domain refuses', async () => {
    const anonymous = await post(url, body, MCP_SERVER_HEADERS);
    expect(anonymous.statusCode).toBe(401);
    server.stubs[useCase].mockResolvedValue({ success: false, error: new ValidationError('no') });
    const refused = await post(url, body);
    expect(refused.statusCode).toBe(400);
  });

  it('counts as a write for the rate limit', () => {
    const route = server.routes.find((candidate) => candidate.method === 'POST' && url.endsWith(candidate.url.split('/').at(-1) ?? '-'));
    expect(route?.config?.agentFamily).toBe('write');
  });
});

describe('GET /agent/v1/projects/:projectId/review-items', () => {
  const url = `${BASE}/review-items`;
  const entry = {
    id: ReviewCommentId.create(THREAD_ID),
    body: { untrusted: true, text: 'Please fix' },
    author: { displayName: 'Rui', kind: 'person' },
    own: false,
    asksYou: true,
    createdAt: AT,
  };
  const item = {
    ...entry,
    kind: 'task',
    state: 'open',
    file: { id: FileNodeId.create(FILE_ID), path: 'docs/a.adoc' },
    line: 3,
    quoted: { untrusted: true, text: 'old' },
    assignee: { displayName: 'Writer', kind: 'agent' },
    assignedToYou: true,
    change: null,
    answersThreadId: null,
    updatedAt: AT,
    replies: [{ ...entry, id: ReviewCommentId.create(SUGGESTION_ID), author: { displayName: 'Writer', kind: 'agent' }, own: true, asksYou: false }],
  };

  it('lists items with their replies as untrusted data, and links the next page', async () => {
    server.stubs.listReviewItems.mockResolvedValue({ success: true, value: { items: [item, { ...item, file: null, line: null, quoted: null, assignee: null, change: { operation: 'DELETE', text: null } }], next: 'k1' } });
    const response = await server.app.inject({ url: `${url}?file=${FILE_ID}&kind=task&state=open&limit=2`, headers: AGENT_HEADERS });
    expect(response.statusCode).toBe(200);
    expect(response.headers['agent-content-trust']).toBe('untrusted');
    expect(response.headers.link).toMatch(/rel="next"/);
    const { items } = response.json();
    expect(items[0]).toEqual({
      id: THREAD_ID,
      body: { untrusted: true, text: 'Please fix' },
      author: { displayName: 'Rui', kind: 'person' },
      own: false,
      asksYou: true,
      createdAt: AT.toISOString(),
      kind: 'task',
      state: 'open',
      file: { id: FILE_ID, path: 'docs/a.adoc' },
      line: 3,
      quoted: { untrusted: true, text: 'old' },
      assignee: { displayName: 'Writer', kind: 'agent' },
      assignedToYou: true,
      change: null,
      answersThreadId: null,
      updatedAt: AT.toISOString(),
      replies: [expect.objectContaining({ id: SUGGESTION_ID, own: true, body: { untrusted: true, text: 'Please fix' } })],
    });
    expect(items[1]).toMatchObject({ file: null, line: null, quoted: null, assignee: null, change: { op: 'DELETE', text: null } });
    expect(server.stubs.listReviewItems.mock.calls[0]?.[1]).toMatchObject({ kind: 'task', state: 'open', after: null, limit: 2 });
    const cursor = /cursor=([^>&]+)/.exec(String(response.headers.link))?.[1];
    await server.app.inject({ url: `${url}?cursor=${cursor}`, headers: AGENT_HEADERS });
    expect(server.stubs.listReviewItems.mock.calls[1]?.[1]).toMatchObject({ kind: null, state: null, fileNodeId: null, after: 'k1', limit: 50 });
  });

  it('still lists a suggestion and what was replied to it once its file is deleted', async () => {
    const world = await peopleWorld();
    const suggestion = makeSuggestion({ projectId: PROJECT, documentId: world.document, exact: 'Hello', text: 'Hi', authorId: USER, grantId: GRANT, at: NOW });
    await world.reviews.create(suggestion);
    const said = new domain.ReviewComment(
      domain.ReviewCommentId.create('550e8400-e29b-41d4-a716-446655440066'), PROJECT, world.document, suggestion.id, 'comment', 'Not like this', USER,
    );
    await world.reviews.create(said);
    world.reviews.loseDocument(world.document);
    const listing = new domain.ListAgentReviewItemsUseCase({ ...world.review, users: world.users, members: world.members });
    server.stubs.listReviewItems.mockImplementation((_request: unknown, input: { kind: null; state: null; after: string | null; limit: number }) =>
      listing.execute({ principal: { grantId: GRANT } }, { ...input, projectId: PROJECT, fileNodeId: null }),
    );
    const response = await server.app.inject({ url, headers: AGENT_HEADERS });
    expect(response.statusCode).toBe(200);
    expect(response.json().items).toEqual([
      expect.objectContaining({ id: suggestion.id.value, file: null, state: 'outdated', replies: [expect.objectContaining({ id: said.id.value })] }),
    ]);
  });

  it('answers 401, 403, 404 and 400', async () => {
    const anonymous = await server.app.inject({ url, headers: MCP_SERVER_HEADERS });
    server.stubs.listReviewItems.mockResolvedValueOnce(refusedForRole()).mockResolvedValueOnce(notInGrant());
    const refused = await server.app.inject({ url, headers: AGENT_HEADERS });
    const missing = await server.app.inject({ url, headers: AGENT_HEADERS });
    const kind = await server.app.inject({ url: `${url}?kind=rumour`, headers: AGENT_HEADERS });
    const file = await server.app.inject({ url: `${url}?file=nope`, headers: AGENT_HEADERS });
    expect([anonymous, refused, missing, kind, file].map(({ statusCode }) => statusCode)).toEqual([401, 403, 404, 400, 400]);
  });
});

describe('GET /agent/v1/projects/:projectId/suggestion-decisions', () => {
  const url = `${BASE}/suggestion-decisions`;

  it("lists the decisions with a person's reason as untrusted data", async () => {
    server.stubs.listSuggestionDecisions.mockResolvedValue({
      success: true,
      value: [
        { id: SUGGESTION_ID, decision: 'rejected', reason: { untrusted: true, text: 'It depends' }, decidedAt: AT },
        { id: THREAD_ID, decision: 'accepted', reason: null, decidedAt: AT },
      ],
    });
    const response = await server.app.inject({ url: `${url}?limit=2`, headers: AGENT_HEADERS });
    expect(response.statusCode).toBe(200);
    expect(response.headers['agent-content-trust']).toBe('untrusted');
    expect(response.json()).toEqual({
      items: [
        { id: SUGGESTION_ID, decision: 'rejected', reason: { untrusted: true, text: 'It depends' }, decidedAt: AT.toISOString() },
        { id: THREAD_ID, decision: 'accepted', reason: null, decidedAt: AT.toISOString() },
      ],
    });
    expect(server.stubs.listSuggestionDecisions.mock.calls[0]?.[1]).toMatchObject({ limit: 2 });
  });

  it('answers 401, 403, 404 and 400', async () => {
    const anonymous = await server.app.inject({ url, headers: MCP_SERVER_HEADERS });
    server.stubs.listSuggestionDecisions.mockResolvedValueOnce(refusedForRole()).mockResolvedValueOnce(notInGrant());
    const refused = await server.app.inject({ url, headers: AGENT_HEADERS });
    const missing = await server.app.inject({ url, headers: AGENT_HEADERS });
    const malformed = await server.app.inject({ url: `${url}?limit=none`, headers: AGENT_HEADERS });
    expect([anonymous, refused, missing, malformed].map(({ statusCode }) => statusCode)).toEqual([401, 403, 404, 400]);
  });
});

describe('POST /agent/v1/projects/:projectId/review-items/:itemId/replies', () => {
  const url = `${BASE}/review-items/${THREAD_ID}/replies`;

  it('stores a reply with the names it mentions', async () => {
    server.stubs.replyAsAgent.mockResolvedValue({ success: true, value: stored() });
    const response = await post(url, { body: 'On it, @Rui', mentions: [{ displayName: 'Rui', kind: 'person' }] });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({ id: SUGGESTION_ID, createdAt: AT.toISOString() });
    const input = server.stubs.replyAsAgent.mock.calls[0]?.[1];
    expect([input.threadId.value, input.body, input.mentions]).toEqual([THREAD_ID, 'On it, @Rui', [{ displayName: 'Rui', kind: 'person' }]]);
    const route = server.routes.find((candidate) => candidate.method === 'POST' && candidate.url.endsWith('/replies'));
    expect(route?.config?.agentFamily).toBe('write');
  });

  it('answers 401, 403, 404 and 400', async () => {
    const anonymous = await post(url, { body: 'Hi' }, MCP_SERVER_HEADERS);
    server.stubs.replyAsAgent
      .mockResolvedValueOnce(refusedForRole())
      .mockResolvedValueOnce(notInGrant())
      .mockResolvedValueOnce({ success: false, error: new ValidationError('A mention names nobody') });
    const answers = [anonymous, await post(url, { body: 'Hi' }), await post(url, { body: 'Hi' }), await post(url, { body: 'Hi' })];
    const empty = await post(url, { body: '' });
    const unknown = await post(url, { body: 'Hi', mentions: [{ userId: THREAD_ID }] });
    expect([...answers, empty, unknown].map(({ statusCode }) => statusCode)).toEqual([401, 403, 404, 400, 400, 400]);
  });
});

describe('the agent interface', () => {
  it('gives agents no way to accept or reject', () => {
    const urls = server.routes.map(({ url }) => url);
    expect(urls.filter((url) => /accept|reject|approve/.test(url))).toEqual([]);
  });

  it('describes the bodies of the review writes', async () => {
    const response = await server.app.inject({ method: 'GET', url: '/agent/v1/openapi.json', headers: AGENT_HEADERS });
    const body = response.json().paths['/projects/{projectId}/proposals'].post.requestBody.content['application/json'].schema;
    expect(body).toMatchObject({ type: 'object', required: ['title', 'rationale', 'suggestions'] });
  });
});
