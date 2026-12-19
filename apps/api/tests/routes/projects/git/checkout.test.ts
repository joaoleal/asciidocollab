import { randomUUID } from 'crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { GitOperation, GitOperationId, DocumentId, GitOperationInProgressError } from '@asciidocollab/domain';
import type { EnqueueGitOperationInput } from '@asciidocollab/domain';
import type { GitWorkerResult, GitWorkerStatusData } from '@asciidocollab/infrastructure';
import { GitWorkerTransportError } from '@asciidocollab/infrastructure';
import { gitCheckoutRoutes } from '../../../../src/routes/projects/git/checkout';
import { errorHandler } from '../../../../src/plugins/error-handler';

jest.mock('../../../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _reply: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => ACTOR_ID),
}));

const ACTOR_ID = '550e8400-e29b-41d4-a716-446655440001';
const PROJECT_ID = '550e8400-e29b-41d4-a716-446655440002';

function cleanStatus(): GitWorkerStatusData {
  return {
    currentBranch: 'main',
    changes: [],
    syncStatus: 'UP_TO_DATE',
    provider: 'github',
    defaultBranch: 'main',
    lastKnownRemoteHead: 'abc123',
    lastSyncAt: null,
  };
}

function dirtyStatus(): GitWorkerStatusData {
  return {
    ...cleanStatus(),
    changes: [{ path: 'a.adoc', changeType: 'modified', state: 'unstaged' }],
  };
}

interface HarnessOptions {
  /** The caller's role on `PROJECT_ID`, or null for "not a member". */
  role?: string | null;
  /** Document ids `findActiveDocumentIds` should report as open; empty by default. */
  activeDocumentIds?: DocumentId[];
  /** What `getStatus` resolves to; defaults to a clean tree. */
  statusResult?: GitWorkerResult<GitWorkerStatusData>;
  /** When set, `getStatus` throws this instead of resolving. */
  statusError?: Error;
  /**
   * Makes the enqueue mock behave like the real `GitOperation_one_active_per_project` partial-unique
   * index: the first enqueue succeeds, and every later one throws `GitOperationInProgressError` the
   * way the Prisma repository converts that index's P2002 violation.
   */
  singleActiveOperation?: boolean;
}

function buildHarness(options: HarnessOptions = {}) {
  const {
    role = 'editor',
    activeDocumentIds = [],
    statusResult = { ok: true, data: cleanStatus() },
    statusError,
    singleActiveOperation = false,
  } = options;
  const enqueuedOperations: EnqueueGitOperationInput[] = [];
  const auditSave = jest.fn();
  const watch = jest.fn();
  const findActiveDocumentIds = jest.fn(async () => activeDocumentIds);
  const getStatus = jest.fn(async () => {
    if (statusError) throw statusError;
    return statusResult;
  });

  const enqueue = jest.fn(async (input: EnqueueGitOperationInput) => {
    if (singleActiveOperation && enqueuedOperations.length > 0) {
      throw new GitOperationInProgressError();
    }
    enqueuedOperations.push(input);
    return new GitOperation(
      GitOperationId.create(randomUUID()),
      input.projectId,
      input.kind,
      'QUEUED',
      input.triggeredByUserId,
      input.branch ?? null,
    );
  });

  const app = Fastify();
  app.setErrorHandler(errorHandler);

  const build = async (): Promise<FastifyInstance> => {
    await app.register(rateLimit, { global: false });
    app.decorate('gitOperationWatcher', { watch, watchActive: jest.fn(), watchConnect: jest.fn() });
    app.decorate('config', { git: { rateLimitMax: 20, rateLimitWindow: 60_000 } } as never);
    app.decorate('repos', {
      projectMember: {
        findByCompositeKey: jest.fn(async () => (role === null ? null : { role: { value: role } })),
      },
      auditLog: { save: auditSave },
      gitOperation: { enqueue },
      collaborationSession: { findActiveDocumentIds },
    } as never);
    app.decorate('stores', { gitWorkerClient: { getStatus } } as never);
    await app.register(gitCheckoutRoutes);
    await app.ready();
    return app;
  };

  return { build, watch, enqueue, enqueuedOperations, auditSave, findActiveDocumentIds, getStatus };
}

function checkout(app: FastifyInstance, projectId: string, body: Record<string, unknown>) {
  return app.inject({ method: 'POST', url: `/api/projects/${projectId}/git/checkout`, payload: body });
}

describe('POST /projects/:projectId/git/checkout', () => {
  it('enqueues a BRANCH_SWITCH operation for an editor with a clean tree and no active sessions, answering 202', async () => {
    const { build, watch, enqueuedOperations } = buildHarness();
    const app = await build();

    const response = await checkout(app, PROJECT_ID, { name: 'feature/x' });

    expect(response.statusCode).toBe(202);
    const body = response.json();
    expect(body.operationId).toEqual(expect.any(String));
    expect(body.projectId).toBe(PROJECT_ID);

    expect(enqueuedOperations).toHaveLength(1);
    expect(enqueuedOperations[0]).toMatchObject({
      projectId: expect.objectContaining({ value: PROJECT_ID }),
      kind: 'BRANCH_SWITCH',
      branch: 'feature/x',
      triggeredByUserId: expect.objectContaining({ value: ACTOR_ID }),
    });

    // Every client of the project hears when it is over.
    expect(watch).toHaveBeenCalledWith(expect.objectContaining({ kind: enqueuedOperations[0].kind }));

    await app.close();
  });

  it('answers 409 uncommitted_changes when the tree is dirty and stashLocal is not set, without enqueuing', async () => {
    const { build, enqueue } = buildHarness({ statusResult: { ok: true, data: dirtyStatus() } });
    const app = await build();

    const response = await checkout(app, PROJECT_ID, { name: 'feature/x' });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: { code: 'uncommitted_changes' } });
    expect(enqueue).not.toHaveBeenCalled();

    await app.close();
  });

  it('enqueues despite a dirty tree when stashLocal is true, and does not persist stashLocal onto the operation', async () => {
    const { build, enqueue, enqueuedOperations, getStatus } = buildHarness({
      statusResult: { ok: true, data: dirtyStatus() },
    });
    const app = await build();

    const response = await checkout(app, PROJECT_ID, { name: 'feature/x', stashLocal: true });

    expect(response.statusCode).toBe(202);
    expect(enqueue).toHaveBeenCalledTimes(1);
    // stashLocal:true skips the status gate entirely, so getStatus is never consulted.
    expect(getStatus).not.toHaveBeenCalled();
    expect(enqueuedOperations[0]).not.toHaveProperty('stashLocal');
    expect(Object.keys(enqueuedOperations[0]).toSorted()).toEqual(
      ['branch', 'kind', 'projectId', 'triggeredByUserId'].toSorted(),
    );

    await app.close();
  });

  it('answers 409 open_files_need_confirm when files are open and confirmation is not given', async () => {
    const { build, enqueue } = buildHarness({
      activeDocumentIds: [DocumentId.create(randomUUID())],
    });
    const app = await build();

    const response = await checkout(app, PROJECT_ID, { name: 'feature/x' });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: { code: 'open_files_need_confirm' } });
    expect(enqueue).not.toHaveBeenCalled();

    await app.close();
  });

  it('enqueues when open sessions exist but the caller confirms', async () => {
    const { build, enqueue, enqueuedOperations } = buildHarness({
      activeDocumentIds: [DocumentId.create(randomUUID())],
    });
    const app = await build();

    const response = await checkout(app, PROJECT_ID, {
      name: 'feature/x',
      confirmAffectsOpenFiles: true,
    });

    expect(response.statusCode).toBe(202);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueuedOperations[0]).toMatchObject({ kind: 'BRANCH_SWITCH', branch: 'feature/x' });

    await app.close();
  });

  it('lists the single unacknowledged condition in the 409 details', async () => {
    const dirty = buildHarness({ statusResult: { ok: true, data: dirtyStatus() } });
    const dirtyApp = await dirty.build();
    const open = buildHarness({ activeDocumentIds: [DocumentId.create(randomUUID())] });
    const openApp = await open.build();

    const dirtyResponse = await checkout(dirtyApp, PROJECT_ID, { name: 'feature/x' });
    const openResponse = await checkout(openApp, PROJECT_ID, { name: 'feature/x' });

    expect(dirtyResponse.json().error.details).toEqual({ requiredConfirmations: ['uncommitted_changes'] });
    expect(openResponse.json().error.details).toEqual({ requiredConfirmations: ['open_files_need_confirm'] });

    await dirtyApp.close();
    await openApp.close();
  });

  it('reports BOTH conditions in one 409 when the tree is dirty and files are open, so one confirmation can cover them', async () => {
    const { build, enqueue, findActiveDocumentIds } = buildHarness({
      statusResult: { ok: true, data: dirtyStatus() },
      activeDocumentIds: [DocumentId.create(randomUUID())],
    });
    const app = await build();

    const response = await checkout(app, PROJECT_ID, { name: 'feature/x' });

    expect(response.statusCode).toBe(409);
    const { error } = response.json();
    // The primary code stays the first condition checked, so a caller reading only `code` still
    // recognises the refusal as a confirmation request.
    expect(error.code).toBe('uncommitted_changes');
    expect(error.details).toEqual({ requiredConfirmations: ['uncommitted_changes', 'open_files_need_confirm'] });
    expect(error.message).toMatch(/uncommitted/i);
    expect(error.message).toMatch(/open/i);
    expect(findActiveDocumentIds).toHaveBeenCalledTimes(1);
    expect(enqueue).not.toHaveBeenCalled();

    await app.close();
  });

  it('enqueues a dirty tree with open files once BOTH acknowledgements are sent together', async () => {
    const { build, enqueue, getStatus, findActiveDocumentIds } = buildHarness({
      statusResult: { ok: true, data: dirtyStatus() },
      activeDocumentIds: [DocumentId.create(randomUUID())],
    });
    const app = await build();

    const response = await checkout(app, PROJECT_ID, {
      name: 'feature/x',
      stashLocal: true,
      confirmAffectsOpenFiles: true,
    });

    expect(response.statusCode).toBe(202);
    expect(enqueue).toHaveBeenCalledTimes(1);
    // Every acknowledged condition is skipped outright rather than re-read.
    expect(getStatus).not.toHaveBeenCalled();
    expect(findActiveDocumentIds).not.toHaveBeenCalled();

    await app.close();
  });

  it('still refuses with open_files_need_confirm when only stashLocal was acknowledged', async () => {
    const { build, enqueue } = buildHarness({
      statusResult: { ok: true, data: dirtyStatus() },
      activeDocumentIds: [DocumentId.create(randomUUID())],
    });
    const app = await build();

    const response = await checkout(app, PROJECT_ID, { name: 'feature/x', stashLocal: true });

    expect(response.statusCode).toBe(409);
    expect(response.json().error).toMatchObject({
      code: 'open_files_need_confirm',
      details: { requiredConfirmations: ['open_files_need_confirm'] },
    });
    expect(enqueue).not.toHaveBeenCalled();

    await app.close();
  });

  it('still refuses with uncommitted_changes when only the open-files acknowledgement was sent', async () => {
    const { build, enqueue } = buildHarness({
      statusResult: { ok: true, data: dirtyStatus() },
      activeDocumentIds: [DocumentId.create(randomUUID())],
    });
    const app = await build();

    const response = await checkout(app, PROJECT_ID, { name: 'feature/x', confirmAffectsOpenFiles: true });

    expect(response.statusCode).toBe(409);
    expect(response.json().error).toMatchObject({
      code: 'uncommitted_changes',
      details: { requiredConfirmations: ['uncommitted_changes'] },
    });
    expect(enqueue).not.toHaveBeenCalled();

    await app.close();
  });

  it('answers 502 when the worker is unreachable while checking status', async () => {
    const { build, enqueue } = buildHarness({ statusError: new GitWorkerTransportError('boom') });
    const app = await build();

    const response = await checkout(app, PROJECT_ID, { name: 'feature/x' });

    expect(response.statusCode).toBe(502);
    expect(response.json().error.code).toBe('git_worker_unavailable');
    expect(enqueue).not.toHaveBeenCalled();

    await app.close();
  });

  it('propagates a non-transport error from getStatus rather than swallowing it', async () => {
    const { build, enqueue } = buildHarness({ statusError: new Error('unexpected failure') });
    const app = await build();

    const response = await checkout(app, PROJECT_ID, { name: 'feature/x' });

    expect(response.statusCode).toBe(500);
    expect(response.json().error.code).toBe('INTERNAL_ERROR');
    expect(enqueue).not.toHaveBeenCalled();

    await app.close();
  });

  it('maps a domain refusal from getStatus via sendGitErrorResponse instead of enqueuing', async () => {
    const { build, enqueue } = buildHarness({
      statusResult: { ok: false, error: 'RepositoryNotConnectedError' },
    });
    const app = await build();

    const response = await checkout(app, PROJECT_ID, { name: 'feature/x' });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: { code: 'repository_not_connected' } });
    expect(enqueue).not.toHaveBeenCalled();

    await app.close();
  });

  it('answers 409 git_operation_in_progress — not 500 — for a second checkout while one is already active', async () => {
    const { build } = buildHarness({ singleActiveOperation: true });
    const app = await build();

    const first = await checkout(app, PROJECT_ID, { name: 'feature/x' });
    const second = await checkout(app, PROJECT_ID, { name: 'feature/y' });

    expect(first.statusCode).toBe(202);
    // `enqueue` signals this refusal by throwing, and `DomainError` carries no `statusCode`, so an
    // uncaught throw reaches the global error handler as an opaque 500 INTERNAL_ERROR. It must
    // instead come back as the same 409 every synchronous git route sends for this refusal.
    expect(second.statusCode).toBe(409);
    expect(second.json()).toMatchObject({ error: { code: 'git_operation_in_progress' } });

    await app.close();
  });

  it.each(['HEAD~1', '--force', 'main:other', 'a'.repeat(40)])('answers 400 for %p, which names no branch, and never enqueues', async (name) => {
    const { build, enqueue } = buildHarness();
    const app = await build();

    const response = await checkout(app, PROJECT_ID, { name, stashLocal: true });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('validation_error');
    expect(enqueue).not.toHaveBeenCalled();

    await app.close();
  });

  it('answers 403 for a non-editor and never enqueues an operation', async () => {
    const { build, enqueue } = buildHarness({ role: 'viewer' });
    const app = await build();

    const response = await checkout(app, PROJECT_ID, { name: 'feature/x' });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ error: { code: 'insufficient_role' } });
    expect(enqueue).not.toHaveBeenCalled();

    await app.close();
  });

  it('answers 403 for a non-member and never enqueues an operation', async () => {
    const { build, enqueue } = buildHarness({ role: null });
    const app = await build();

    const response = await checkout(app, PROJECT_ID, { name: 'feature/x' });

    expect(response.statusCode).toBe(403);
    expect(enqueue).not.toHaveBeenCalled();

    await app.close();
  });

  it('answers 429 once the caller has spent the git rate limit', async () => {
    const { enqueue, auditSave, findActiveDocumentIds, getStatus } = buildHarness();
    const app = Fastify();
    app.setErrorHandler(errorHandler);
    await app.register(rateLimit, { global: false });
    app.decorate('gitOperationWatcher', { watch: jest.fn(), watchActive: jest.fn(), watchConnect: jest.fn() });
    app.decorate('config', { git: { rateLimitMax: 1, rateLimitWindow: 60_000 } } as never);
    app.decorate('repos', {
      projectMember: { findByCompositeKey: jest.fn(async () => ({ role: { value: 'editor' } })) },
      auditLog: { save: auditSave },
      gitOperation: { enqueue },
      collaborationSession: { findActiveDocumentIds },
    } as never);
    app.decorate('stores', { gitWorkerClient: { getStatus } } as never);
    await app.register(gitCheckoutRoutes);
    await app.ready();

    const first = await checkout(app, PROJECT_ID, { name: 'feature/x' });
    const second = await checkout(app, PROJECT_ID, { name: 'feature/x' });

    expect(first.statusCode).toBe(202);
    expect(second.statusCode).toBe(429);

    await app.close();
  });

  it('answers 401 when the caller is not authenticated', async () => {
    const { requireAuth: realRequireAuth } = jest.requireActual<typeof import('../../../../src/plugins/require-auth')>(
      '../../../../src/plugins/require-auth',
    );
    const app = Fastify();
    app.setErrorHandler(errorHandler);
    await app.register(rateLimit, { global: false });
    app.decorate('gitOperationWatcher', { watch: jest.fn(), watchActive: jest.fn(), watchConnect: jest.fn() });
    app.decorate('config', { git: { rateLimitMax: 20, rateLimitWindow: 60_000 } } as never);
    app.addHook('preHandler', async (request) => {
      (request as unknown as { session: Record<string, unknown> }).session = {};
    });
    app.addHook('preHandler', realRequireAuth);
    app.decorate('repos', {
      projectMember: { findByCompositeKey: jest.fn() },
      auditLog: { save: jest.fn() },
      gitOperation: { enqueue: jest.fn() },
      collaborationSession: { findActiveDocumentIds: jest.fn() },
    } as never);
    app.decorate('stores', { gitWorkerClient: { getStatus: jest.fn() } } as never);
    await app.register(gitCheckoutRoutes);
    await app.ready();

    const response = await checkout(app, PROJECT_ID, { name: 'feature/x' });

    expect(response.statusCode).toBe(401);

    await app.close();
  });
});
