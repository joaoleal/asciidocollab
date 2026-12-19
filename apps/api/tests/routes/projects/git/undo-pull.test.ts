import Fastify, { type FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';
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
}

function buildHarness(options: HarnessOptions = {}) {
  const { role = 'editor', clientResult = { ok: true, data: { operationId: 'op-1', headCommit: 'abc123' } }, clientError, writesSettle = true } = options;
  const settledWrites = jest.fn(async () => writesSettle);

  const undoPull = jest.fn(async () => {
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
      auditLog: { save: auditSave },
    } as never);
    app.decorate('contentWrites', { settled: settledWrites });
    app.decorate('fileTreeEventBus', { emit, subscribe: jest.fn() });
    app.decorate('gitOperationWatcher', { watch: jest.fn(), watchActive });
    app.decorate('stores', { gitWorkerClient: { undoPull } } as never);
    await app.register(gitUndoPullRoutes);
    await app.ready();
    return app;
  };

  return { build, undoPull, auditSave, emit, watchActive };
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

  it('answers 429 once the caller has spent the git rate limit', async () => {
    const { undoPull, auditSave } = buildHarness();
    const app = Fastify();
    app.setErrorHandler(errorHandler);
    await app.register(rateLimit, { global: false });
    app.decorate('config', { git: { rateLimitMax: 1, rateLimitWindow: 60_000 } } as never);
    app.decorate('repos', {
      projectMember: { findByCompositeKey: jest.fn(async () => ({ role: { value: 'editor' } })) },
      auditLog: { save: auditSave },
    } as never);
    app.decorate('contentWrites', { settled: async () => true });
    app.decorate('fileTreeEventBus', { emit: jest.fn(), subscribe: jest.fn() });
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
