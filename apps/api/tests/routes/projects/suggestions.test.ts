import Fastify from 'fastify';
import {
  AgentGrantId,
  PendingAction,
  PendingActionId,
  PermissionDeniedError,
  ProjectId,
  ProjectNotFoundError,
} from '@asciidocollab/domain';
import { reviewQueueRoutes } from '../../../src/routes/projects/suggestions';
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
const QUEUE_URL = `/projects/${PROJECT_ID}/review-queue`;
const COUNT_URL = `/projects/${PROJECT_ID}/review-queue/count`;
const CREATED = new Date('2026-12-20T12:00:00.000Z');
const getReviewQueue = jest.fn();
const countReviewQueue = jest.fn();

/**
 * Builds the review queue routes with scripted use cases.
 *
 * @returns The ready server.
 */
async function buildTestServer() {
  const app = Fastify();
  decorateApp(app, 'agent', {
    getReviewQueue: { execute: getReviewQueue },
    countReviewQueue: { execute: countReviewQueue },
  });
  await app.register(reviewQueueRoutes);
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
      value: { items: [{ kind: 'pending-action', action: deletion(), agentName: 'Writer', userName: 'Eddie' }], total: 1, next: null },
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
            agent: { displayName: 'Writer', kind: 'agent' },
            actsFor: 'Eddie',
            decidedBy: null,
            failureReason: null,
            createdAt: CREATED.toISOString(),
            expiresAt: new Date(CREATED.getTime() + 86_400_000).toISOString(),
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
});
