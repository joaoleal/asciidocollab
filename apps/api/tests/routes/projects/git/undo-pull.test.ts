import Fastify, { type FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import {
  AUDIT_GIT_PULL_UNDONE,
  GitOperation,
  GitOperationId,
  ProjectId,
  UserId,
  type GitOperationKind,
  type GitOperationState,
} from '@asciidocollab/domain';
import { GitWorkerTransportError } from '@asciidocollab/infrastructure';
import { gitUndoPullRoutes } from '../../../../src/routes/projects/git/undo-pull';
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
  clientResult?: unknown;
  clientError?: Error;
  /** Whether the project's other writes land in time. */
  writesSettle?: boolean;
  /** The newest undo operation of the project once the worker was called (none before it). */
  undoAfterwards?: GitOperation | null;
  /** The operation waiting on a conflict when the request came in, and what it was once the worker was called. */
  awaitingConflict?: { readonly before: GitOperation; readonly afterwards: GitOperation };
  /** Who the audit trail says abandoned that conflict, if anybody. */
  abandonedBy?: string;
}

const PULL_ID = '550e8400-e29b-41d4-a716-446655440020';
const UNDO_ID = '550e8400-e29b-41d4-a716-446655440021';

/** An operation of `PROJECT_ID` begun by the caller. */
function operation(id: string, kind: GitOperationKind, state: GitOperationState, errorCode: string | null = null): GitOperation {
  return new GitOperation(GitOperationId.create(id), ProjectId.create(PROJECT_ID), kind, state, UserId.create(ACTOR_ID), null, 0, null, errorCode);
}

function buildHarness(options: HarnessOptions = {}) {
  const { role = 'editor', clientResult = { ok: true, data: { operationId: 'op-1', headCommit: 'abc123' } }, clientError, writesSettle = true } = options;
  const settledWrites = jest.fn(async () => writesSettle);
  let workerCalled = false;
  const gitOperation = {
    findMostRecentByKind: jest.fn(async () => (workerCalled ? (options.undoAfterwards ?? null) : null)),
    findActiveOperation: jest.fn(async () => options.awaitingConflict?.before ?? null),
    findById: jest.fn(async () => options.awaitingConflict?.afterwards ?? null),
  };
  const findWithFilters = jest.fn(async (filters: { userId?: string; actionType?: string }) => {
    const abandoned = options.abandonedBy !== undefined && options.awaitingConflict !== undefined;
    const items =
      abandoned && filters.userId === options.abandonedBy && filters.actionType === AUDIT_GIT_PULL_UNDONE
        ? [{ userId: UserId.create(options.abandonedBy ?? ACTOR_ID), action: AUDIT_GIT_PULL_UNDONE, resourceId: options.awaitingConflict?.before.id.value }]
        : [];
    return { items, total: items.length, page: 1, limit: 20 };
  });
  const watch = jest.fn();

  const undoPull = jest.fn(async () => {
    workerCalled = true;
    if (clientError) throw clientError;
    return clientResult;
  });
  const auditSave = jest.fn();
  const emit = jest.fn();
  const watchActive = jest.fn(async () => undefined);

  const app = Fastify();
  app.setErrorHandler(errorHandler);

  const build = async (): Promise<FastifyInstance> => {
    await app.register(rateLimit, { global: false });
    app.decorate('config', { git: { rateLimitMax: 20, rateLimitWindow: 60_000 } } as never);
    app.decorate('repos', {
      projectMember: {
        findByCompositeKey: jest.fn(async () => (role === null ? null : { role: { value: role } })),
      },
      auditLog: { save: auditSave, findWithFilters },
      gitOperation,
    } as never);
    app.decorate('contentWrites', { settled: settledWrites });
    app.decorate('fileTreeEventBus', { emit, subscribe: jest.fn(), subscribeAll: jest.fn() });
    app.decorate('gitOperationWatcher', { watch, watchActive, watchConnect: jest.fn() });
    app.decorate('stores', { gitWorkerClient: { undoPull } } as never);
    await app.register(gitUndoPullRoutes);
    await app.ready();
    return app;
  };

  return { build, undoPull, auditSave, emit, watchActive, watch, gitOperation };
}

function postUndo(app: FastifyInstance, projectId: string, payload: Record<string, unknown> = {}) {
  return app.inject({ method: 'POST', url: `/api/projects/${projectId}/git/undo-pull`, payload });
}

describe('POST /projects/:projectId/git/undo-pull', () => {
  it('returns 202 {operationId} for an editor, surfacing exactly what the RPC returned', async () => {
    const { build, undoPull } = buildHarness({
      clientResult: { ok: true, data: { operationId: 'op-99', headCommit: 'cafef00d' } },
    });
    const app = await build();

    const response = await postUndo(app, PROJECT_ID);

    expect(response.statusCode).toBe(202);
    expect(response.json()).toEqual({ operationId: 'op-99' });
    expect(undoPull).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID });

    await app.close();
  });

  it('tells every client of the project to re-read the tree once it landed, and only then', async () => {
    const landed = buildHarness();
    const refused = buildHarness({ clientResult: { ok: false, error: 'GitOperationInProgressError' } });

    const landedApp = await landed.build();
    await postUndo(landedApp, PROJECT_ID);
    const refusedApp = await refused.build();
    await postUndo(refusedApp, PROJECT_ID);

    expect(landed.emit.mock.calls).toEqual([[PROJECT_ID, { type: 'tree-changed' }]]);
    expect(refused.emit).not.toHaveBeenCalled();
    await landedApp.close();
    await refusedApp.close();
  });

  it('announces the end of one the worker still has to finish, instead of calling it done', async () => {
    const { build, emit, watchActive } = buildHarness({ clientResult: { ok: false, error: 'LandingUnfinishedError' } });
    const app = await build();

    const response = await postUndo(app, PROJECT_ID);

    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('landing_unfinished');
    expect(watchActive).toHaveBeenCalledWith(expect.objectContaining({ value: PROJECT_ID }));
    expect(emit).not.toHaveBeenCalled();
    await app.close();
  });

  it('answers 403 for a non-editor and never calls the worker client (denial path)', async () => {
    const { build, undoPull } = buildHarness({ role: 'viewer' });
    const app = await build();

    const response = await postUndo(app, PROJECT_ID);

    expect(response.statusCode).toBe(403);
    expect(undoPull).not.toHaveBeenCalled();

    await app.close();
  });

  it('answers 403 for a non-member and never calls the worker client', async () => {
    const { build, undoPull } = buildHarness({ role: null });
    const app = await build();

    const response = await postUndo(app, PROJECT_ID);

    expect(response.statusCode).toBe(403);
    expect(undoPull).not.toHaveBeenCalled();

    await app.close();
  });

  it('maps NothingToUndoError to 409 nothing_to_undo', async () => {
    const { build } = buildHarness({ clientResult: { ok: false, error: 'NothingToUndoError' } });
    const app = await build();

    const response = await postUndo(app, PROJECT_ID);

    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('nothing_to_undo');

    await app.close();
  });

  it('answers 502 when the worker is unreachable', async () => {
    const { build } = buildHarness({ clientError: new GitWorkerTransportError('boom') });
    const app = await build();

    const response = await postUndo(app, PROJECT_ID);

    expect(response.statusCode).toBe(502);
    expect(response.json().error.code).toBe('git_worker_unavailable');

    await app.close();
  });

  describe('when the answer of the worker is lost (it finishes an undo whether or not anybody waits)', () => {
    const lost = new GitWorkerTransportError('git-worker request to /internal/git/undo-pull failed: timeout');

    it('answers that the operation the user named was undone when the undo the request began succeeded', async () => {
      const { build, emit } = buildHarness({ clientError: lost, undoAfterwards: operation(UNDO_ID, 'UNDO_PULL', 'SUCCEEDED') });
      const app = await build();

      const response = await postUndo(app, PROJECT_ID, { operationId: PULL_ID });

      expect(response.statusCode).toBe(202);
      expect(response.json()).toEqual({ operationId: PULL_ID });
      expect(emit).toHaveBeenCalledWith(PROJECT_ID, { type: 'tree-changed' });
      await app.close();
    });

    it('answers that a conflict was abandoned when the operation waiting on it ended so', async () => {
      const { build, emit } = buildHarness({
        clientError: lost,
        awaitingConflict: {
          before: operation(PULL_ID, 'PULL', 'AWAITING_CONFLICT'),
          afterwards: operation(PULL_ID, 'PULL', 'ABORTED'),
        },
        abandonedBy: ACTOR_ID,
      });
      const app = await build();

      const response = await postUndo(app, PROJECT_ID);

      expect(response.statusCode).toBe(202);
      expect(response.json()).toEqual({ operationId: PULL_ID });
      expect(emit).toHaveBeenCalledWith(PROJECT_ID, { type: 'tree-changed' });
      await app.close();
    });

    it('never takes a conflict somebody else abandoned meanwhile for the outcome of this undo', async () => {
      const { build, emit } = buildHarness({
        clientError: lost,
        awaitingConflict: {
          before: operation(PULL_ID, 'PULL', 'AWAITING_CONFLICT'),
          afterwards: operation(PULL_ID, 'PULL', 'ABORTED'),
        },
        abandonedBy: '550e8400-e29b-41d4-a716-446655440099',
      });
      const app = await build();

      const response = await postUndo(app, PROJECT_ID);

      expect(response.statusCode).toBe(502);
      expect(emit).not.toHaveBeenCalled();
      await app.close();
    });

    it('answers that it is still being finished, and watches it, while the undo is still running', async () => {
      const running = operation(UNDO_ID, 'UNDO_PULL', 'RUNNING');
      const { build, emit, watch } = buildHarness({ clientError: lost, undoAfterwards: running });
      const app = await build();

      const response = await postUndo(app, PROJECT_ID, { operationId: PULL_ID });

      expect(response.statusCode).toBe(409);
      expect(response.json().error.code).toBe('landing_unfinished');
      expect(watch).toHaveBeenCalledWith(running);
      expect(emit).not.toHaveBeenCalled();
      await app.close();
    });

    it('answers that the abandoned conflict is still being undone, and watches it, while that is running', async () => {
      const abandoning = operation(PULL_ID, 'PULL', 'RUNNING');
      const { build, emit, watch } = buildHarness({
        clientError: lost,
        awaitingConflict: { before: operation(PULL_ID, 'PULL', 'AWAITING_CONFLICT'), afterwards: abandoning },
      });
      const app = await build();

      const response = await postUndo(app, PROJECT_ID);

      expect(response.statusCode).toBe(409);
      expect(response.json().error.code).toBe('landing_unfinished');
      expect(watch).toHaveBeenCalledWith(abandoning);
      expect(emit).not.toHaveBeenCalled();
      await app.close();
    });

    it('answers with the failure of an undo that failed', async () => {
      const { build } = buildHarness({
        clientError: lost,
        undoAfterwards: operation(UNDO_ID, 'UNDO_PULL', 'FAILED', 'RepositoryUnreachableError'),
      });
      const app = await build();

      const response = await postUndo(app, PROJECT_ID, { operationId: PULL_ID });

      expect(response.json().error.code).toBe('repository_unreachable');
      await app.close();
    });

    it('answers the refusal of an undo that would lose later work, announcing no change', async () => {
      const { build, emit } = buildHarness({
        clientError: lost,
        undoAfterwards: operation(UNDO_ID, 'UNDO_PULL', 'ABORTED', 'ChangedSinceOperationError'),
      });
      const app = await build();

      const response = await postUndo(app, PROJECT_ID, { operationId: PULL_ID });

      expect(response.statusCode).toBe(409);
      expect(response.json().error.code).toBe('changed_since_operation');
      expect(emit).not.toHaveBeenCalled();
      await app.close();
    });

    it('says the worker is unavailable only when nothing was begun for the request', async () => {
      const { build } = buildHarness({
        clientError: lost,
        awaitingConflict: {
          before: operation(PULL_ID, 'PULL', 'AWAITING_CONFLICT'),
          afterwards: operation(PULL_ID, 'PULL', 'AWAITING_CONFLICT'),
        },
      });
      const app = await build();

      const response = await postUndo(app, PROJECT_ID);

      expect(response.statusCode).toBe(502);
      await app.close();
    });
  });

  it('answers 429 once the caller has spent the git rate limit', async () => {
    const { undoPull, auditSave, gitOperation } = buildHarness();
    const app = Fastify();
    app.setErrorHandler(errorHandler);
    await app.register(rateLimit, { global: false });
    app.decorate('config', { git: { rateLimitMax: 1, rateLimitWindow: 60_000 } } as never);
    app.decorate('repos', {
      projectMember: { findByCompositeKey: jest.fn(async () => ({ role: { value: 'editor' } })) },
      auditLog: { save: auditSave },
      gitOperation,
    } as never);
    app.decorate('contentWrites', { settled: async () => true });
    app.decorate('fileTreeEventBus', { emit: jest.fn(), subscribe: jest.fn(), subscribeAll: jest.fn() });
    app.decorate('stores', { gitWorkerClient: { undoPull } } as never);
    await app.register(gitUndoPullRoutes);
    await app.ready();

    const first = await postUndo(app, PROJECT_ID);
    const second = await postUndo(app, PROJECT_ID);

    expect(first.statusCode).toBe(202);
    expect(second.statusCode).toBe(429);

    await app.close();
  });

  it('propagates a non-transport worker failure instead of reporting the worker unavailable', async () => {
    const { build } = buildHarness({ clientError: new Error('unexpected failure') });
    const app = await build();

    const response = await postUndo(app, PROJECT_ID);

    expect(response.statusCode).toBe(500);
    expect(response.json().error.code).toBe('INTERNAL_ERROR');

    await app.close();
  });

  it('answers 409 with the commits and files at stake when work was done since', async () => {
    const since = {
      reason: 'commits',
      commits: [{ hash: 'abc', authorName: 'Rita', subject: 'Later work' }],
      commitCount: 1,
      paths: ['a.adoc'],
      pathCount: 1,
    };
    const { build, emit } = buildHarness({ clientResult: { ok: false, error: 'ChangedSinceOperationError', since } });
    const app = await build();

    const response = await postUndo(app, PROJECT_ID);

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({
      error: { code: 'changed_since_operation', message: expect.any(String), details: since },
    });
    expect(emit).not.toHaveBeenCalled();
    await app.close();
  });

  it('answers the same refusal without details when the worker named none', async () => {
    const { build } = buildHarness({ clientResult: { ok: false, error: 'ChangedSinceOperationError' } });
    const app = await build();
    const response = await postUndo(app, PROJECT_ID);
    expect(response.statusCode).toBe(409);
    expect(response.json().error).not.toHaveProperty('details');
    await app.close();
  });

  it('passes on which operation the user means, and rejects one that is no id', async () => {
    const { build, undoPull } = buildHarness();
    const app = await build();
    const operationId = '550e8400-e29b-41d4-a716-446655440003';

    const named = await postUndo(app, PROJECT_ID, { operationId });
    const malformed = await postUndo(app, PROJECT_ID, { operationId: 'latest' });

    expect(named.statusCode).toBe(202);
    expect(malformed.statusCode).toBe(400);
    expect(undoPull.mock.calls).toEqual([[{ projectId: PROJECT_ID, actorId: ACTOR_ID, operationId }]]);
    await app.close();
  });

  it('answers 409 without undoing anything while files are still being written', async () => {
    const { build, undoPull } = buildHarness({ writesSettle: false });
    const app = await build();

    const response = await postUndo(app, PROJECT_ID);

    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('changes_not_settled');
    expect(undoPull).not.toHaveBeenCalled();
    await app.close();
  });

  it('answers 404 for a project with no repository', async () => {
    const { build } = buildHarness({ clientResult: { ok: false, error: 'RepositoryNotConnectedError' } });
    const app = await build();
    const response = await postUndo(app, PROJECT_ID);
    expect(response.statusCode).toBe(404);
    await app.close();
  });
});
