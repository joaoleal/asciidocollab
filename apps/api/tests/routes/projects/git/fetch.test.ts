import { randomUUID } from 'crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { GitOperation, GitOperationId, GitOperationInProgressError, ProjectId, UserId } from '@asciidocollab/domain';
import type { EnqueueGitOperationInput } from '@asciidocollab/domain';
import { gitFetchRoutes } from '../../../../src/routes/projects/git/fetch';
import { errorHandler } from '../../../../src/plugins/error-handler';

jest.mock('../../../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _reply: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => ACTOR_ID),
}));

const ACTOR_ID = '550e8400-e29b-41d4-a716-446655440001';
const PROJECT_ID = '550e8400-e29b-41d4-a716-446655440002';

interface HarnessOptions {
  /** The caller's role on `PROJECT_ID`, or null for "not a member". */
  role?: string | null;
  /** Whether the project has a connected repository row. */
  connected?: boolean;
  /** Makes every enqueue after the first throw, like the one-active-operation partial index. */
  singleActiveOperation?: boolean;
  /** The git rate limit to register the route with. */
  rateLimitMax?: number;
  /** An operation already holding the project's slot before the first request. */
  activeOperation?: GitOperation | null;
  /** The project's most recent FETCH, as the operation history would report it. */
  mostRecentFetch?: GitOperation | null;
}

/** Builds an operation row for the harness. */
function gitOperation(
  kind: GitOperation['kind'],
  state: GitOperation['state'],
  finishedAt: Date | null = null,
): GitOperation {
  return new GitOperation(
    GitOperationId.create(randomUUID()),
    ProjectId.create(PROJECT_ID),
    kind,
    state,
    UserId.create(ACTOR_ID),
    null,
    0,
    null,
    null,
    null,
    finishedAt,
  );
}

function buildHarness(options: HarnessOptions = {}) {
  const { role = 'viewer', connected = true, singleActiveOperation = false, rateLimitMax = 20 } = options;
  const enqueuedOperations: EnqueueGitOperationInput[] = [];
  let active: GitOperation | null = options.activeOperation ?? null;

  const enqueue = jest.fn(async (input: EnqueueGitOperationInput) => {
    if (active !== null || (singleActiveOperation && enqueuedOperations.length > 0)) {
      throw new GitOperationInProgressError();
    }
    enqueuedOperations.push(input);
    const queued = new GitOperation(
      GitOperationId.create(randomUUID()),
      input.projectId,
      input.kind,
      'QUEUED',
      input.triggeredByUserId,
      input.branch ?? null,
    );
    if (singleActiveOperation) active = queued;
    return queued;
  });
  const findActiveOperation = jest.fn(async () => active);
  const findMostRecentByKind = jest.fn(async () => options.mostRecentFetch ?? null);
  const findByProjectId = jest.fn(async () => (connected ? { projectId: { value: PROJECT_ID } } : null));

  const build = async (): Promise<FastifyInstance> => {
    const app = Fastify();
    app.setErrorHandler(errorHandler);
    await app.register(rateLimit, { global: false });
    app.decorate('gitOperationWatcher', { watch: jest.fn(), watchActive: jest.fn(), watchConnect: jest.fn() });
    app.decorate('config', { git: { rateLimitMax, rateLimitWindow: 60_000 } } as never);
    app.decorate('repos', {
      projectMember: {
        findByCompositeKey: jest.fn(async () => (role === null ? null : { role: { value: role } })),
      },
      auditLog: { save: jest.fn() },
      gitRepository: { findByProjectId },
      gitOperation: { enqueue, findActiveOperation, findMostRecentByKind },
    } as never);
    await app.register(gitFetchRoutes);
    await app.ready();
    return app;
  };

  return { build, enqueue, enqueuedOperations, findByProjectId, findActiveOperation };
}

function requestFetch(app: FastifyInstance, projectId: string = PROJECT_ID) {
  return app.inject({ method: 'POST', url: `/api/projects/${projectId}/git/fetch`, payload: {} });
}

describe('POST /projects/:projectId/git/fetch', () => {
  it('queues a remote refresh for any project member and answers 202 with the operation to poll', async () => {
    const { build, enqueuedOperations } = buildHarness({ role: 'viewer' });
    const app = await build();

    const response = await requestFetch(app);

    expect(response.statusCode).toBe(202);
    const body = response.json();
    expect(body.operationId).toEqual(expect.any(String));
    expect(body.projectId).toBe(PROJECT_ID);
    expect(enqueuedOperations).toHaveLength(1);
    expect(enqueuedOperations[0]).toMatchObject({
      projectId: expect.objectContaining({ value: PROJECT_ID }),
      kind: 'FETCH',
      triggeredByUserId: expect.objectContaining({ value: ACTOR_ID }),
    });

    await app.close();
  });

  it('answers 403 for a non-member without looking up the repository or queueing anything', async () => {
    const { build, enqueue, findByProjectId } = buildHarness({ role: null });
    const app = await build();

    const response = await requestFetch(app);

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ error: { code: 'insufficient_role' } });
    expect(findByProjectId).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();

    await app.close();
  });

  it('answers 404 repository_not_connected when the project has no connected repository', async () => {
    const { build, enqueue } = buildHarness({ connected: false });
    const app = await build();

    const response = await requestFetch(app);

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: { code: 'repository_not_connected' } });
    expect(enqueue).not.toHaveBeenCalled();

    await app.close();
  });

  it('joins a check that is already running instead of refusing a second one', async () => {
    const { build, enqueuedOperations } = buildHarness({ singleActiveOperation: true });
    const app = await build();

    const first = await requestFetch(app);
    const second = await requestFetch(app);

    expect(first.statusCode).toBe(202);
    expect(second.statusCode).toBe(202);
    expect(second.json().operationId).toBe(first.json().operationId);
    expect(enqueuedOperations).toHaveLength(1);

    await app.close();
  });

  it('joins the background refresh when one is already queued or running', async () => {
    const background = gitOperation('FETCH', 'RUNNING');
    const { build, enqueue } = buildHarness({ activeOperation: background });
    const app = await build();

    const response = await requestFetch(app);

    expect(response.statusCode).toBe(202);
    expect(response.json().operationId).toBe(background.id.value);
    expect(enqueue).not.toHaveBeenCalled();

    await app.close();
  });

  it('answers with a refresh that finished moments ago rather than fetching again', async () => {
    const justFinished = gitOperation('FETCH', 'SUCCEEDED', new Date());
    const { build, enqueue } = buildHarness({ mostRecentFetch: justFinished });
    const app = await build();

    const response = await requestFetch(app);

    expect(response.statusCode).toBe(202);
    expect(response.json().operationId).toBe(justFinished.id.value);
    expect(enqueue).not.toHaveBeenCalled();

    await app.close();
  });

  it('fetches again when the last refresh is older than a few seconds, or failed', async () => {
    const stale = gitOperation('FETCH', 'SUCCEEDED', new Date(Date.now() - 60_000));
    const failed = gitOperation('FETCH', 'FAILED', new Date());

    for (const mostRecentFetch of [stale, failed]) {
      const { build, enqueuedOperations } = buildHarness({ mostRecentFetch });
      const app = await build();

      const response = await requestFetch(app);

      expect(response.statusCode).toBe(202);
      expect(response.json().operationId).not.toBe(mostRecentFetch.id.value);
      expect(enqueuedOperations).toHaveLength(1);
      await app.close();
    }
  });

  it('follows a check that queued between its own look and its own enqueue', async () => {
    const racer = gitOperation('FETCH', 'QUEUED');
    const { build, findActiveOperation } = buildHarness({ activeOperation: racer });
    // The first look sees a free project; by the enqueue another member's check holds the slot.
    findActiveOperation.mockResolvedValueOnce(null);
    const app = await build();

    const response = await requestFetch(app);

    expect(response.statusCode).toBe(202);
    expect(response.json().operationId).toBe(racer.id.value);

    await app.close();
  });

  it("answers 409 git_operation_in_progress while another member's operation holds the project", async () => {
    const { build } = buildHarness({ activeOperation: gitOperation('PULL', 'RUNNING') });
    const app = await build();

    const response = await requestFetch(app);

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: { code: 'git_operation_in_progress' } });

    await app.close();
  });

  it('answers 429 once the caller has spent the git rate limit', async () => {
    const { build } = buildHarness({ rateLimitMax: 1 });
    const app = await build();

    const first = await requestFetch(app);
    const second = await requestFetch(app);

    expect(first.statusCode).toBe(202);
    expect(second.statusCode).toBe(429);

    await app.close();
  });
});
