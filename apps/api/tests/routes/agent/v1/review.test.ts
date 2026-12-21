import {
  AgentRefusal,
  AgentRefusedError,
  AnchorsChangedError,
  CollaborativeDocumentUnavailableError,
  DocumentId,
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
import { AGENT_HEADERS, FILE_ID, PROJECT_ID, buildAgentV1Server, notInGrant, refusedForRole, type AgentV1Server } from './agent-v1-server';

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

  it.each([
    ['no title', { ...PROPOSAL, title: '' }],
    ['no suggestions', { ...PROPOSAL, suggestions: [] }],
    ['an unknown field', { ...PROPOSAL, accept: true }],
    ['an anchor of two kinds', { ...PROPOSAL, suggestions: [{ ...SUGGESTION, anchor: { lines: [1, 2], section: 'a' } }] }],
    ['a change to a whole file', { ...PROPOSAL, suggestions: [{ ...SUGGESTION, op: 'CREATE_FILE' }] }],
    ['a staged file', { ...PROPOSAL, suggestions: [{ ...SUGGESTION, stagedAssetId: THREAD_ID }] }],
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
    expect(response.json().conflicts).toEqual([{ index: 1, reason: 'changed', current: 'odd' }, { index: 2, reason: 'changed', current: null }]);
  });

  it('answers 401 without a token and 400 for a value the domain refuses', async () => {
    const anonymous = await post(url, body, {});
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

describe('the agent interface', () => {
  it('gives agents no way to accept or reject', () => {
    const urls = server.routes.map(({ url }) => url);
    expect(urls.filter((url) => /accept|reject|approve/.test(url))).toEqual([]);
  });

  it('describes the bodies of the review writes', async () => {
    const response = await server.app.inject({ method: 'GET', url: '/agent/v1/openapi.json' });
    const body = response.json().paths['/projects/{projectId}/proposals'].post.requestBody.content['application/json'].schema;
    expect(body).toMatchObject({ type: 'object', required: ['title', 'rationale', 'suggestions'] });
  });
});
