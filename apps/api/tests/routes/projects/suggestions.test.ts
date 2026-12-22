import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import {
  AgentGrantId,
  DocumentId,
  FileNodeId,
  FileNodeNotFoundError,
  GitOperationInProgressError,
  PendingAction,
  PendingActionId,
  PermissionDeniedError,
  ProjectId,
  ProjectNotFoundError,
  ReviewAnchor,
  ReviewComment,
  ReviewCommentId,
  ReviewItemNotFoundError,
  Timestamps,
  ValidationError,
} from '@asciidocollab/domain';
import { reviewQueueRoutes, suggestionRoutes } from '../../../src/routes/projects/suggestions';
import { decorateApp } from '../../helpers/decorate-app';

jest.mock('../../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _reply: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => '550e8400-e29b-41d4-a716-446655440001'),
}));

const ACTOR_ID = '550e8400-e29b-41d4-a716-446655440001';
const PROJECT_ID = '550e8400-e29b-41d4-a716-446655440002';
const GRANT_ID = '550e8400-e29b-41d4-a716-446655440003';
const ACTION_ID = '550e8400-e29b-41d4-a716-446655440004';
const FILE_ID = '550e8400-e29b-41d4-a716-446655440005';
const SUGGESTION_ASSET_ID = '550e8400-e29b-41d4-a716-446655440008';
const QUEUE_URL = `/projects/${PROJECT_ID}/review-queue`;
const COUNT_URL = `/projects/${PROJECT_ID}/review-queue/count`;
const CREATED = new Date('2026-12-20T12:00:00.000Z');
const getReviewQueue = jest.fn();
const countReviewQueue = jest.fn();
const createSuggestion = jest.fn();
const acceptSuggestions = jest.fn();
const undoAcceptedChanges = jest.fn();
const rejectSuggestions = jest.fn();
const readSuggestionImage = jest.fn();
const LIMIT = { rateLimitMax: 60, rateLimitWindow: 60_000 };

/**
 * Builds the review queue routes with scripted use cases.
 *
 * @param reviewQueueCount - The limit of the count.
 * @returns The ready server.
 */
async function buildTestServer(reviewQueueCount = LIMIT) {
  const app = Fastify();
  await app.register(rateLimit, { global: false });
  decorateApp(app, 'config', {
    agent: { browser: { reviewQueueCount, suggestionCreate: LIMIT, suggestionAccept: LIMIT, suggestionUndoAccept: LIMIT, suggestionReject: LIMIT } },
  });
  decorateApp(app, 'agent', {
    createSuggestion: { execute: createSuggestion },
    acceptSuggestions: { execute: acceptSuggestions },
    undoAcceptedChanges: { execute: undoAcceptedChanges },
    rejectSuggestions: { execute: rejectSuggestions },
    readSuggestionImage: { execute: readSuggestionImage },
    getReviewQueue: { execute: getReviewQueue },
    countReviewQueue: { execute: countReviewQueue },
  });
  await app.register(reviewQueueRoutes);
  await app.register(suggestionRoutes);
  await app.ready();
  return app;
}

/**
 * Builds an undecided delete the agent asked for.
 *
 * @returns The action.
 */
function deletion(): PendingAction {
  return PendingAction.create({
    id: PendingActionId.create(ACTION_ID),
    projectId: ProjectId.create(PROJECT_ID),
    grantId: AgentGrantId.create(GRANT_ID),
    requestedById: null,
    kind: 'DELETE',
    payload: { fileNodeId: FILE_ID },
    effects: ['Deletes install.adoc', 'Removes its 3 review comments'],
    state: 'PENDING',
    decidedById: null,
    decidedAt: null,
    failureReason: null,
    expiresAt: new Date(CREATED.getTime() + 86_400_000),
    createdAt: CREATED,
  });
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('GET /projects/:projectId/review-queue', () => {
  it('pages what waits for a decision, each pending action with the agent and the member it acts for', async () => {
    getReviewQueue.mockResolvedValue({
      success: true,
      value: { items: [{ kind: 'pending-action', action: deletion(), agentName: 'Writer', userName: 'Eddie', requestedByName: 'Vera', mayApprove: false, mayReject: true, image: null }], total: 1, next: null },
    });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: `${QUEUE_URL}?agent=${GRANT_ID}&file=${FILE_ID}&limit=10` });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual({
      entries: [
        {
          kind: 'pending-action',
          pendingAction: {
            id: ACTION_ID,
            projectId: PROJECT_ID,
            kind: 'DELETE',
            state: 'PENDING',
            summary: 'Deletes install.adoc',
            effects: ['Deletes install.adoc', 'Removes its 3 review comments'],
            grantId: '550e8400-e29b-41d4-a716-446655440003',
            agent: { displayName: 'Writer', kind: 'agent' },
            actsFor: 'Eddie',
            askedBy: 'Vera',
            mayApprove: false,
            mayReject: true,
            decidedBy: null,
            failureReason: null,
            createdAt: CREATED.toISOString(),
            expiresAt: new Date(CREATED.getTime() + 86_400_000).toISOString(),
            image: null,
          },
        },
      ],
      total: 1,
      nextCursor: null,
    });
    const input = getReviewQueue.mock.calls[0]?.[0];
    expect([input?.actorId.value, input?.projectId.value, input?.grantId?.value, input?.fileNodeId?.value, input?.limit]).toEqual([
      ACTOR_ID,
      PROJECT_ID,
      GRANT_ID,
      FILE_ID,
      10,
    ]);
  });

  it('says which pending action brings a new image and which file it replaces', async () => {
    const image = { mediaType: 'image/png', replacedFileId: FileNodeId.create(FILE_ID) };
    const base = { kind: 'pending-action', action: deletion(), agentName: 'Writer', userName: 'Eddie', requestedByName: null, mayApprove: true, mayReject: true };
    getReviewQueue.mockResolvedValue({
      success: true,
      value: { items: [{ ...base, image }, { ...base, image: { ...image, replacedFileId: null } }], total: 2, next: null },
    });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: QUEUE_URL });
    expect(response.json().entries.map((entry: { pendingAction: { image: unknown } }) => entry.pendingAction.image)).toEqual([
      { mediaType: 'image/png', replacedFileId: FILE_ID },
      { mediaType: 'image/png', replacedFileId: null },
    ]);
    await app.close();
  });

  it('lists suggestions with their change, file, proposal and who asked for them', async () => {
    const suggestion = new ReviewComment(
      ReviewCommentId.create(ACTION_ID),
      ProjectId.create(PROJECT_ID),
      DocumentId.create(FILE_ID),
      null,
      'suggestion',
      '',
      null,
      null,
      null,
      null,
      null,
      null,
      new ReviewAnchor(null, { prefix: '', exact: 'old', suffix: '' }, 7, null),
      new Timestamps(CREATED, CREATED),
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
        grantId: AgentGrantId.create(GRANT_ID),
        answersThreadId: null,
        requestedById: null,
      },
    );
    const item = {
      kind: 'suggestion',
      suggestion,
      file: { fileNodeId: FileNodeId.create(FILE_ID), path: 'docs/install.adoc' },
      image: null,
      proposal: null,
      agentName: 'Writer',
      userName: 'Eddie',
      requestedByName: 'Vera',
    };
    const cursor = `001797768000000_${ACTION_ID}`;
    getReviewQueue.mockResolvedValue({ success: true, value: { items: [item], total: 2, next: cursor } });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: `${QUEUE_URL}?cursor=${cursor}` });
    expect(response.statusCode).toBe(200);
    expect(getReviewQueue.mock.calls[0]?.[0]).toMatchObject({ after: cursor });
    expect(response.json()).toEqual({
      entries: [
        {
          kind: 'suggestion',
          suggestion: {
            id: ACTION_ID,
            proposal: null,
            grantId: GRANT_ID,
            fileId: FILE_ID,
            filePath: 'docs/install.adoc',
            line: 7,
            op: 'REPLACE',
            outcome: 'OPEN',
            expected: { untrusted: true, text: 'old' },
            text: { untrusted: true, text: 'new' },
            image: null,
            rationale: null,
            author: { displayName: 'Writer', kind: 'agent' },
            actsFor: 'Eddie',
            askedBy: 'Vera',
            answersThreadId: null,
            createdAt: CREATED.toISOString(),
            updatedAt: CREATED.toISOString(),
          },
        },
      ],
      total: 2,
      nextCursor: cursor,
    });
  });

  it('names the file a suggestion about a whole file creates or replaces, and the new image it brings', async () => {
    const fileSuggestion = (operation: 'CREATE_FILE' | 'REPLACE_BINARY') =>
      new ReviewComment(
        ReviewCommentId.create(operation === 'CREATE_FILE' ? ACTION_ID : GRANT_ID),
        ProjectId.create(PROJECT_ID),
        null, null, 'suggestion', '', null, null, null, null, null, null, null,
        new Timestamps(CREATED, CREATED),
        {
          operation,
          text: operation === 'CREATE_FILE' ? '= Appendix\n' : null,
          assetId: operation === 'CREATE_FILE' ? null : SUGGESTION_ASSET_ID,
          targetPath: operation === 'CREATE_FILE' ? 'appendix.adoc' : null,
          targetFileNodeId: operation === 'CREATE_FILE' ? null : FileNodeId.create(FILE_ID),
          baseAssetSha256: operation === 'CREATE_FILE' ? null : 'a'.repeat(64),
          outcome: 'OPEN', rejectReason: null, proposalId: null, grantId: AgentGrantId.create(GRANT_ID), answersThreadId: null, requestedById: null,
        },
      );
    const described = { proposal: null, agentName: 'Writer', userName: 'Eddie', requestedByName: null, kind: 'suggestion' };
    getReviewQueue.mockResolvedValue({
      success: true,
      value: {
        items: [
          { ...described, suggestion: fileSuggestion('CREATE_FILE'), file: { fileNodeId: null, path: 'appendix.adoc' }, image: null },
          {
            ...described,
            suggestion: fileSuggestion('REPLACE_BINARY'),
            file: { fileNodeId: FileNodeId.create(FILE_ID), path: 'images/cover.png' },
            image: { mediaType: 'image/png', replacedFileId: FileNodeId.create(FILE_ID) },
          },
        ],
        total: 2,
        next: null,
      },
    });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: QUEUE_URL });
    expect(response.statusCode).toBe(200);
    expect(response.json().entries.map(({ suggestion }: { suggestion: object }) => suggestion)).toMatchObject([
      { op: 'CREATE_FILE', fileId: null, filePath: 'appendix.adoc', text: { untrusted: true, text: '= Appendix\n' }, image: null, line: null },
      { op: 'REPLACE_BINARY', fileId: FILE_ID, filePath: 'images/cover.png', text: null, image: { mediaType: 'image/png', replacedFileId: FILE_ID } },
    ]);
    await app.close();
  });

  it('reads no filter as every agent and every file, from the first page', async () => {
    getReviewQueue.mockResolvedValue({ success: true, value: { items: [], total: 0, next: null } });
    const app = await buildTestServer();
    await app.inject({ method: 'GET', url: QUEUE_URL });
    expect(getReviewQueue.mock.calls[0]?.[0]).toMatchObject({ grantId: null, fileNodeId: null, after: null, limit: 50 });
  });

  it('answers 403 for a non-member, 404 for a missing project and 400 for a malformed filter', async () => {
    getReviewQueue.mockResolvedValueOnce({ success: false, error: new PermissionDeniedError('Permission denied') });
    getReviewQueue.mockResolvedValueOnce({ success: false, error: new ProjectNotFoundError(PROJECT_ID) });
    const app = await buildTestServer();
    const refused = await app.inject({ method: 'GET', url: QUEUE_URL });
    const missing = await app.inject({ method: 'GET', url: QUEUE_URL });
    const malformed = await app.inject({ method: 'GET', url: `${QUEUE_URL}?agent=nope` });
    expect([refused.statusCode, missing.statusCode, malformed.statusCode]).toEqual([403, 404, 400]);
  });
});

describe('GET /projects/:projectId/review-queue/count', () => {
  it('counts the open suggestions and pending actions', async () => {
    countReviewQueue.mockResolvedValue({ success: true, value: { suggestions: 0, pendingActions: 2, total: 2 } });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: COUNT_URL });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual({ suggestions: 0, pendingActions: 2, total: 2 });
    const input = countReviewQueue.mock.calls[0]?.[0];
    expect([input?.actorId.value, input?.projectId.value]).toEqual([ACTOR_ID, PROJECT_ID]);
  });

  it('answers 403 for a non-member, 404 for a missing project and 400 for a malformed project id', async () => {
    countReviewQueue.mockResolvedValueOnce({ success: false, error: new PermissionDeniedError('Permission denied') });
    countReviewQueue.mockResolvedValueOnce({ success: false, error: new ProjectNotFoundError(PROJECT_ID) });
    const app = await buildTestServer();
    const refused = await app.inject({ method: 'GET', url: COUNT_URL });
    const missing = await app.inject({ method: 'GET', url: COUNT_URL });
    const malformed = await app.inject({ method: 'GET', url: '/projects/nope/review-queue/count' });
    expect([refused.statusCode, missing.statusCode, malformed.statusCode]).toEqual([403, 404, 400]);
    expect(countReviewQueue).toHaveBeenCalledTimes(2);
  });

  it('answers 429 once the configured limit is spent', async () => {
    countReviewQueue.mockResolvedValue({ success: true, value: { suggestions: 0, pendingActions: 0, total: 0 } });
    const app = await buildTestServer({ rateLimitMax: 1, rateLimitWindow: 60_000 });
    const first = await app.inject({ method: 'GET', url: COUNT_URL });
    const second = await app.inject({ method: 'GET', url: COUNT_URL });
    expect([first.statusCode, second.statusCode]).toEqual([200, 429]);
    expect(countReviewQueue).toHaveBeenCalledTimes(1);
  });
});

describe('deciding suggestions', () => {
  const SUGGESTION_ID = '550e8400-e29b-41d4-a716-446655440006';
  const OTHER_ID = '550e8400-e29b-41d4-a716-446655440007';
  const BASE = `/projects/${PROJECT_ID}/suggestions`;
  const items = [{ id: SUGGESTION_ID, updatedAt: CREATED.toISOString() }];
  const anchor = { relPos: 'AAEC', quote: { prefix: 'The ', exact: 'old', suffix: ' text' }, lineHint: 3, sectionId: '_one' };
  const change = { fileId: FILE_ID, range: 'AAEC', expected: 'new', replacement: 'old' };

  const REQUESTS = [
    ['making a suggestion', createSuggestion, BASE, { fileId: FILE_ID, anchor, text: 'new', rationale: 'Clearer.' }],
    ['accepting', acceptSuggestions, `${BASE}/accept`, { items }],
    ['undoing an accept', undoAcceptedChanges, `${BASE}/undo-accept`, { changes: [change] }],
    ['rejecting', rejectSuggestions, `${BASE}/reject`, { items, reason: 'Too short.' }],
  ] as const;

  it('stores a person’s suggestion', async () => {
    createSuggestion.mockResolvedValue({ success: true, value: { id: ReviewCommentId.create(SUGGESTION_ID) } });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'POST', url: BASE, payload: REQUESTS[0][3] });
    expect([response.statusCode, response.json()]).toEqual([201, { id: SUGGESTION_ID }]);
    const input = createSuggestion.mock.calls[0]?.[0];
    expect(input).toMatchObject({
      text: 'new',
      rationale: 'Clearer.',
      anchor: { relPos: new Uint8Array([0, 1, 2]), quote: anchor.quote, lineHint: 3, sectionId: '_one' },
    });
    expect([input.actorId.value, input.projectId.value, input.fileNodeId.value]).toEqual([ACTOR_ID, PROJECT_ID, FILE_ID]);
  });

  it('accepts exactly the listed versions and answers what undoing needs', async () => {
    acceptSuggestions.mockResolvedValue({
      success: true,
      value: {
        accepted: [{ id: ReviewCommentId.create(SUGGESTION_ID), fileNodeId: FileNodeId.create(FILE_ID), range: new Uint8Array([0, 1, 2]), text: 'new', replaced: 'old' }],
        acceptedFiles: [{ id: ReviewCommentId.create(OTHER_ID), fileNodeId: FileNodeId.create(FILE_ID), path: 'images/cover.png' }],
        outdated: [{ id: ReviewCommentId.create(OTHER_ID), current: 'odd' }],
        skipped: [{ id: ReviewCommentId.create(ACTION_ID), reason: 'missing' }],
      },
    });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'POST', url: `${BASE}/accept`, payload: { items } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      accepted: [{ id: SUGGESTION_ID, fileId: FILE_ID, range: 'AAEC', text: 'new', replaced: 'old' }],
      acceptedFiles: [{ id: OTHER_ID, fileId: FILE_ID, path: 'images/cover.png' }],
      outdated: [{ id: OTHER_ID, current: 'odd' }],
      skipped: [{ id: ACTION_ID, reason: 'missing' }],
    });
    expect(acceptSuggestions.mock.calls[0]?.[0].items).toEqual([{ id: ReviewCommentId.create(SUGGESTION_ID), updatedAt: CREATED }]);
  });

  it('takes accepted changes back', async () => {
    undoAcceptedChanges.mockResolvedValue({ success: true, value: { undone: 0, left: [{ index: 0, reason: 'changed' }] } });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'POST', url: `${BASE}/undo-accept`, payload: { changes: [change] } });
    expect([response.statusCode, response.json()]).toEqual([200, { undone: 0, left: [{ index: 0, reason: 'changed' }] }]);
    expect(undoAcceptedChanges.mock.calls[0]?.[0].changes).toEqual([
      { fileNodeId: FileNodeId.create(FILE_ID), range: new Uint8Array([0, 1, 2]), expected: 'new', replacement: 'old' },
    ]);
  });

  it('rejects with the reason for the agent', async () => {
    rejectSuggestions.mockResolvedValue({ success: true, value: { rejected: [ReviewCommentId.create(SUGGESTION_ID)], skipped: [] } });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'POST', url: `${BASE}/reject`, payload: { items, reason: 'Too short.' } });
    expect([response.statusCode, response.json()]).toEqual([200, { rejected: [SUGGESTION_ID], skipped: [] }]);
    expect(rejectSuggestions.mock.calls[0]?.[0]).toMatchObject({ reason: 'Too short.' });
  });

  it.each(REQUESTS)('%s answers 403 for who may not edit, 404 for a missing file, 409 while git works, 400 and 500', async (_name, useCase, url, payload) => {
    useCase
      .mockResolvedValueOnce({ success: false, error: new PermissionDeniedError('Permission denied') })
      .mockResolvedValueOnce({ success: false, error: new FileNodeNotFoundError(FILE_ID) })
      .mockResolvedValueOnce({ success: false, error: new GitOperationInProgressError() })
      .mockResolvedValueOnce({ success: false, error: new ValidationError('no') })
      .mockResolvedValueOnce({ success: false, error: new ProjectNotFoundError(PROJECT_ID) });
    const app = await buildTestServer();
    const statuses: number[] = [];
    for (let index = 0; index < 5; index += 1) {
      const response = await app.inject({ method: 'POST', url, payload });
      statuses.push(response.statusCode);
    }
    expect(statuses).toEqual([403, 404, 409, 400, 500]);
  });

  it.each([
    ['a suggestion without a position', BASE, { fileId: FILE_ID, anchor: { quote: anchor.quote }, text: 'new' }],
    ['a suggestion for a malformed file id', BASE, { fileId: '550e8400-e29b-11d4-a716-446655440001', anchor, text: 'new' }],
    ['an accept of nothing', `${BASE}/accept`, { items: [] }],
    ['an accept without a version', `${BASE}/accept`, { items: [{ id: SUGGESTION_ID }] }],
    ['an undo with an unreadable range', `${BASE}/undo-accept`, { changes: [{ ...change, range: '!' }] }],
    ['a reason over 1000 characters', `${BASE}/reject`, { items, reason: 'x'.repeat(1001) }],
  ])('refuses %s', async (_name, url, payload) => {
    const app = await buildTestServer();
    const response = await app.inject({ method: 'POST', url, payload });
    expect([response.statusCode, response.json().error.code]).toEqual([400, 'VALIDATION_ERROR']);
  });
});

describe('GET /projects/:projectId/suggestions/:id/image', () => {
  const SUGGESTION_ID = '550e8400-e29b-41d4-a716-446655440006';
  const url = `/projects/${PROJECT_ID}/suggestions/${SUGGESTION_ID}/image`;

  it('serves the new image unchanged, as a download the browser does not sniff', async () => {
    readSuggestionImage.mockResolvedValue({ success: true, value: { mediaType: 'image/png', bytes: Buffer.from('png bytes'), filename: 'cover.png' } });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url });
    expect(response.statusCode).toBe(200);
    expect(response.rawPayload).toEqual(Buffer.from('png bytes'));
    expect(response.headers).toMatchObject({
      'content-type': 'image/png',
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
      'content-disposition': expect.stringContaining('attachment'),
    });
    expect(response.headers['content-security-policy']).toBeUndefined();
    const input = readSuggestionImage.mock.calls[0]?.[0];
    expect([input.actorId.value, input.projectId.value, input.suggestionId.value]).toEqual([ACTOR_ID, PROJECT_ID, SUGGESTION_ID]);
    await app.close();
  });

  it('serves an SVG in a sandbox that runs no script and loads nothing', async () => {
    readSuggestionImage.mockResolvedValue({ success: true, value: { mediaType: 'image/svg+xml', bytes: Buffer.from('<svg/>'), filename: 'logo.svg' } });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-security-policy']).toBe("sandbox; default-src 'none'; style-src 'unsafe-inline'");
    await app.close();
  });

  it.each([
    ['a non-member', new PermissionDeniedError('Permission denied'), 403],
    ['a missing project', new ProjectNotFoundError(PROJECT_ID), 404],
    ['a suggestion without an image', new ReviewItemNotFoundError(SUGGESTION_ID), 404],
  ])('answers %s', async (_name, error, status) => {
    readSuggestionImage.mockResolvedValue({ success: false, error });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url });
    expect(response.statusCode).toBe(status);
    await app.close();
  });

  it('answers 400 for an id that is no id, without asking for the image', async () => {
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: `/projects/${PROJECT_ID}/suggestions/nope/image` });
    expect(response.statusCode).toBe(400);
    expect(readSuggestionImage).not.toHaveBeenCalled();
    await app.close();
  });
});
