import Fastify, { type FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { GitOperation, GitOperationId, ProjectId, UserId, type GitOperationState } from '@asciidocollab/domain';
import { GitWorkerTransportError } from '@asciidocollab/infrastructure';
import { gitDiscardRoutes, normalizeDiscardBody } from '../../../../src/routes/projects/git/discard';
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
  /** What `discardChanges` resolves to; defaults to a happy result. */
  clientResult?: unknown;
  /** When set, `discardChanges` throws this instead of resolving. */
  clientError?: Error;
  /** What `previewDiscard` resolves to; defaults to a one-file list. */
  previewResult?: unknown;
  /** Whether the project's in-flight writes finished in time. */
  settled?: boolean;
  /** The newest discard operation of the project after the worker was called (null before it). */
  discardAfterwards?: GitOperation | null;
  /** A pull waiting on a conflict when the request came in, and what it was once the worker was called. */
  awaitingConflict?: { readonly before: GitOperation; readonly afterwards: GitOperation };
}

const EARLIER_DISCARD_ID = '550e8400-e29b-41d4-a716-446655440010';
const THIS_DISCARD_ID = '550e8400-e29b-41d4-a716-446655440011';

/** A discard operation of `PROJECT_ID`, begun by the caller unless `by` says otherwise. */
function discardOperation(id: string, state: GitOperationState, extra: { by?: string; errorCode?: string } = {}): GitOperation {
  return new GitOperation(
    GitOperationId.create(id),
    ProjectId.create(PROJECT_ID),
    'DISCARD',
    state,
    UserId.create(extra.by ?? ACTOR_ID),
    null,
    0,
    null,
    extra.errorCode ?? null,
  );
}

const PREVIEW = {
  fingerprint: 'f1',
  changes: [
    { path: 'docs/a.adoc', changeType: 'modified', untracked: false },
    { path: 'docs/new.adoc', previousPath: 'docs/old.adoc', changeType: 'renamed', untracked: true },
  ],
};

function buildHarness(options: HarnessOptions = {}) {
  const {
    role = 'editor',
    clientResult = { ok: true, data: { restoredPaths: ['docs/a.adoc'] } },
    clientError,
    previewResult = { ok: true, data: PREVIEW },
    settled = true,
    discardAfterwards = null,
  } = options;
  const earlierDiscard = discardOperation(EARLIER_DISCARD_ID, 'SUCCEEDED');
  let workerCalled = false;
  const findMostRecentByKind = jest.fn(async () => (workerCalled ? (discardAfterwards ?? earlierDiscard) : earlierDiscard));
  const findActiveOperation = jest.fn(async () => options.awaitingConflict?.before ?? null);
  const findById = jest.fn(async () => options.awaitingConflict?.afterwards ?? null);
  const gitOperation = { findMostRecentByKind, findActiveOperation, findById };

  const discardChanges = jest.fn(async () => {
    workerCalled = true;
    if (clientError) throw clientError;
    return clientResult;
  });
  const previewDiscard = jest.fn(async () => {
    if (clientError) throw clientError;
    return previewResult;
  });
  const settledWrites = jest.fn(async () => settled);
  const auditSave = jest.fn();
  const emit = jest.fn();
  const watchActive = jest.fn(async () => undefined);
  const watch = jest.fn();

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
      gitOperation,
    } as never);
    app.decorate('fileTreeEventBus', { emit, subscribe: jest.fn(), subscribeAll: jest.fn() });
    app.decorate('stores', { gitWorkerClient: { discardChanges, previewDiscard } } as never);
    app.decorate('contentWrites', { settled: settledWrites });
    app.decorate('gitOperationWatcher', { watch, watchActive, watchConnect: jest.fn() });
    await app.register(gitDiscardRoutes);
    await app.ready();
    return app;
  };

  return { build, discardChanges, previewDiscard, settledWrites, auditSave, emit, watchActive, watch, gitOperation };
}

function discard(app: FastifyInstance, projectId: string, payload: Record<string, unknown>) {
  return app.inject({ method: 'POST', url: `/api/projects/${projectId}/git/discard`, payload });
}

describe('normalizeDiscardBody', () => {
  it('normalizes a non-empty paths array to {paths, fromCommit: undefined}', () => {
    expect(normalizeDiscardBody({ fingerprint: 'f1', paths: ['a.adoc', 'b.adoc'] })).toEqual({
      paths: ['a.adoc', 'b.adoc'],
      fromCommit: undefined,
      fingerprint: 'f1',
    });
  });

  it('normalizes a path+commit pair to {paths: [path], fromCommit: commit}', () => {
    expect(normalizeDiscardBody({ fingerprint: 'f1', path: 'a.adoc', commit: 'abc123' })).toEqual({
      paths: ['a.adoc'],
      fromCommit: 'abc123',
      fingerprint: 'f1',
    });
  });

  it('rejects a body with neither shape', () => {
    expect(normalizeDiscardBody({ fingerprint: 'f1' })).toBeNull();
  });

  it('rejects a body with both shapes present', () => {
    expect(normalizeDiscardBody({ fingerprint: 'f1', paths: ['a.adoc'], path: 'a.adoc', commit: 'abc123' })).toBeNull();
  });

  it('rejects an empty paths array', () => {
    expect(normalizeDiscardBody({ fingerprint: 'f1', paths: [] })).toBeNull();
  });

  it('rejects a non-array paths and a non-string entry', () => {
    expect(normalizeDiscardBody({ fingerprint: 'f1', paths: 'a.adoc' })).toBeNull();
    expect(normalizeDiscardBody({ fingerprint: 'f1', paths: [1] })).toBeNull();
  });

  it('rejects an empty path or commit', () => {
    expect(normalizeDiscardBody({ fingerprint: 'f1', path: '', commit: 'abc123' })).toBeNull();
    expect(normalizeDiscardBody({ fingerprint: 'f1', path: 'a.adoc', commit: '' })).toBeNull();
  });

  it('rejects a path without a commit and a commit without a path', () => {
    expect(normalizeDiscardBody({ fingerprint: 'f1', path: 'a.adoc' })).toBeNull();
    expect(normalizeDiscardBody({ fingerprint: 'f1', commit: 'abc123' })).toBeNull();
  });

  it('rejects either shape without the fingerprint of the reviewed list', () => {
    expect(normalizeDiscardBody({ paths: ['a.adoc'] })).toBeNull();
    expect(normalizeDiscardBody({ path: 'a.adoc', commit: 'abc123', fingerprint: '' })).toBeNull();
    expect(normalizeDiscardBody({ paths: ['a.adoc'], fingerprint: 1 })).toBeNull();
  });
});

describe('POST /projects/:projectId/git/discard', () => {
  it('discards a plain set of paths, normalizing to {paths, fromCommit: undefined}', async () => {
    const { build, discardChanges } = buildHarness();
    const app = await build();

    const response = await discard(app, PROJECT_ID, { fingerprint: 'f1', paths: ['docs/a.adoc', 'docs/b.adoc'] });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true });
    expect(discardChanges).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      actorId: ACTOR_ID,
      paths: ['docs/a.adoc', 'docs/b.adoc'],
      fromCommit: undefined,
      fingerprint: 'f1',
    });

    await app.close();
  });

  it('tells every client of the project to re-read the tree once it landed, and only then', async () => {
    const landed = buildHarness();
    const refused = buildHarness({ clientResult: { ok: false, error: 'GitOperationInProgressError' } });

    const landedApp = await landed.build();
    await discard(landedApp, PROJECT_ID, { fingerprint: 'f1', paths: ['a.adoc'] });
    const refusedApp = await refused.build();
    await discard(refusedApp, PROJECT_ID, { fingerprint: 'f1', paths: ['a.adoc'] });

    expect(landed.emit.mock.calls).toEqual([[PROJECT_ID, { type: 'tree-changed' }]]);
    expect(refused.emit).not.toHaveBeenCalled();
    await landedApp.close();
    await refusedApp.close();
  });

  it('restores a single file from a commit, normalizing {path, commit} to {paths: [path], fromCommit: commit}', async () => {
    const { build, discardChanges } = buildHarness();
    const app = await build();

    const response = await discard(app, PROJECT_ID, { fingerprint: 'f1', path: 'docs/a.adoc', commit: 'abc123' });

    expect(response.statusCode).toBe(200);
    expect(discardChanges).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      actorId: ACTOR_ID,
      paths: ['docs/a.adoc'],
      fromCommit: 'abc123',
      fingerprint: 'f1',
    });

    await app.close();
  });

  it('rejects a body matching neither shape with 400, without calling the worker', async () => {
    const { build, discardChanges } = buildHarness();
    const app = await build();

    const neither = await discard(app, PROJECT_ID, { fingerprint: 'f1' });
    expect(neither.statusCode).toBe(400);

    const both = await discard(app, PROJECT_ID, { fingerprint: 'f1', paths: ['a.adoc'], path: 'a.adoc', commit: 'abc123' });
    expect(both.statusCode).toBe(400);

    const emptyPaths = await discard(app, PROJECT_ID, { fingerprint: 'f1', paths: [] });
    expect(emptyPaths.statusCode).toBe(400);

    expect(discardChanges).not.toHaveBeenCalled();

    await app.close();
  });

  it('answers 403 for a non-editor and never calls the worker client', async () => {
    const { build, discardChanges } = buildHarness({ role: 'viewer' });
    const app = await build();

    const response = await discard(app, PROJECT_ID, { fingerprint: 'f1', paths: ['docs/a.adoc'] });

    expect(response.statusCode).toBe(403);
    expect(discardChanges).not.toHaveBeenCalled();

    await app.close();
  });

  it('maps RepositoryNotConnectedError to 404', async () => {
    const { build } = buildHarness({ clientResult: { ok: false, error: 'RepositoryNotConnectedError' } });
    const app = await build();

    const response = await discard(app, PROJECT_ID, { fingerprint: 'f1', paths: ['docs/a.adoc'] });

    expect(response.statusCode).toBe(404);

    await app.close();
  });

  it('rejects a discard that names no reviewed list with 400, without calling the worker', async () => {
    const { build, discardChanges } = buildHarness();
    const app = await build();

    const response = await discard(app, PROJECT_ID, { paths: ['a.adoc'] });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('invalid_discard_body');
    expect(discardChanges).not.toHaveBeenCalled();
    await app.close();
  });

  it('announces the end of a discard the worker still has to finish, instead of calling it done', async () => {
    const { build, emit, watchActive } = buildHarness({ clientResult: { ok: false, error: 'LandingUnfinishedError' } });
    const app = await build();

    const response = await discard(app, PROJECT_ID, { paths: ['a.adoc'], fingerprint: 'reviewed' });

    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('landing_unfinished');
    expect(watchActive).toHaveBeenCalledWith(expect.objectContaining({ value: PROJECT_ID }));
    expect(emit).not.toHaveBeenCalled();
    await app.close();
  });

  it('answers 409 changes_outdated when the project no longer matches the reviewed list, and announces no change', async () => {
    const { build, emit } = buildHarness({ clientResult: { ok: false, error: 'ChangesOutdatedError' } });
    const app = await build();

    const response = await discard(app, PROJECT_ID, { fingerprint: 'stale', paths: ['a.adoc'] });

    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('changes_outdated');
    expect(emit).not.toHaveBeenCalled();
    await app.close();
  });

  it('answers 409 changes_not_settled while other writes to the project are still running, without calling the worker', async () => {
    const { build, discardChanges } = buildHarness({ settled: false });
    const app = await build();

    const response = await discard(app, PROJECT_ID, { fingerprint: 'f1', paths: ['a.adoc'] });

    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('changes_not_settled');
    expect(discardChanges).not.toHaveBeenCalled();
    await app.close();
  });

  it('answers 502 when the worker is unreachable', async () => {
    const { build } = buildHarness({ clientError: new GitWorkerTransportError('boom') });
    const app = await build();

    const response = await discard(app, PROJECT_ID, { fingerprint: 'f1', paths: ['docs/a.adoc'] });

    expect(response.statusCode).toBe(502);

    await app.close();
  });

  describe('when the answer of the worker is lost (it finishes a discard whether or not anybody waits)', () => {
    const lost = new GitWorkerTransportError('git-worker request to /internal/git/discard failed: timeout');

    it('answers that it was done when the discard the request began succeeded', async () => {
      const { build, emit } = buildHarness({ clientError: lost, discardAfterwards: discardOperation(THIS_DISCARD_ID, 'SUCCEEDED') });
      const app = await build();

      const response = await discard(app, PROJECT_ID, { fingerprint: 'f1', paths: ['docs/a.adoc'] });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ ok: true });
      expect(emit).toHaveBeenCalledWith(PROJECT_ID, { type: 'tree-changed' });
      await app.close();
    });

    it('answers that it is still being finished, and watches it, while the discard is still running', async () => {
      const running = discardOperation(THIS_DISCARD_ID, 'RUNNING');
      const { build, emit, watch } = buildHarness({ clientError: lost, discardAfterwards: running });
      const app = await build();

      const response = await discard(app, PROJECT_ID, { fingerprint: 'f1', paths: ['docs/a.adoc'] });

      expect(response.statusCode).toBe(409);
      expect(response.json().error.code).toBe('landing_unfinished');
      expect(watch).toHaveBeenCalledWith(running);
      expect(emit).not.toHaveBeenCalled();
      await app.close();
    });

    it('answers with the failure of a discard that failed, and tells clients to re-read the tree', async () => {
      const { build, emit } = buildHarness({
        clientError: lost,
        discardAfterwards: discardOperation(THIS_DISCARD_ID, 'FAILED', { errorCode: 'GitCommandFailedError' }),
      });
      const app = await build();

      const response = await discard(app, PROJECT_ID, { fingerprint: 'f1', paths: ['docs/a.adoc'] });

      expect(response.statusCode).toBe(500);
      expect(response.json().error.code).toBe('git_command_failed');
      expect(emit).toHaveBeenCalledWith(PROJECT_ID, { type: 'tree-changed' });
      await app.close();
    });

    it('answers 409 changes_outdated, announcing no change, when the discard was refused as outdated', async () => {
      const { build, emit } = buildHarness({
        clientError: lost,
        discardAfterwards: discardOperation(THIS_DISCARD_ID, 'ABORTED', { errorCode: 'ChangesOutdatedError' }),
      });
      const app = await build();

      const response = await discard(app, PROJECT_ID, { fingerprint: 'stale', paths: ['docs/a.adoc'] });

      expect(response.statusCode).toBe(409);
      expect(response.json().error.code).toBe('changes_outdated');
      expect(emit).not.toHaveBeenCalled();
      await app.close();
    });

    it('never takes a conflict somebody else abandoned meanwhile for the outcome of a discard', async () => {
      const pull = (state: GitOperationState) =>
        new GitOperation(GitOperationId.create(EARLIER_DISCARD_ID.replace(/0$/, '9')), ProjectId.create(PROJECT_ID), 'PULL', state, UserId.create(ACTOR_ID));
      const { build, emit } = buildHarness({ clientError: lost, awaitingConflict: { before: pull('AWAITING_CONFLICT'), afterwards: pull('ABORTED') } });
      const app = await build();

      const response = await discard(app, PROJECT_ID, { fingerprint: 'f1', paths: ['docs/a.adoc'] });

      expect(response.statusCode).toBe(502);
      expect(emit).not.toHaveBeenCalled();
      await app.close();
    });

    it('says the worker is unavailable only when no discard was begun for the request', async () => {
      const { build, emit } = buildHarness({ clientError: lost });
      const app = await build();

      const response = await discard(app, PROJECT_ID, { fingerprint: 'f1', paths: ['docs/a.adoc'] });

      expect(response.statusCode).toBe(502);
      expect(response.json().error.code).toBe('git_worker_unavailable');
      expect(emit).not.toHaveBeenCalled();
      await app.close();
    });

    it('does not take somebody else\'s newer discard for the outcome of this one', async () => {
      const { build } = buildHarness({
        clientError: lost,
        discardAfterwards: discardOperation(THIS_DISCARD_ID, 'SUCCEEDED', { by: '550e8400-e29b-41d4-a716-446655440099' }),
      });
      const app = await build();

      const response = await discard(app, PROJECT_ID, { fingerprint: 'f1', paths: ['docs/a.adoc'] });

      expect(response.statusCode).toBe(502);
      await app.close();
    });
  });

  it('answers 429 once the caller has spent the git rate limit', async () => {
    const { discardChanges, auditSave, gitOperation } = buildHarness();
    const app = Fastify();
    app.setErrorHandler(errorHandler);
    await app.register(rateLimit, { global: false });
    app.decorate('config', { git: { rateLimitMax: 1, rateLimitWindow: 60_000 } } as never);
    app.decorate('repos', {
      projectMember: { findByCompositeKey: jest.fn(async () => ({ role: { value: 'editor' } })) },
      auditLog: { save: auditSave },
      gitOperation,
    } as never);
    app.decorate('fileTreeEventBus', { emit: jest.fn(), subscribe: jest.fn(), subscribeAll: jest.fn() });
    app.decorate('stores', { gitWorkerClient: { discardChanges } } as never);
    app.decorate('contentWrites', { settled: async () => true });
    await app.register(gitDiscardRoutes);
    await app.ready();

    const first = await discard(app, PROJECT_ID, { fingerprint: 'f1', paths: ['docs/a.adoc'] });
    const second = await discard(app, PROJECT_ID, { fingerprint: 'f1', paths: ['docs/a.adoc'] });

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(429);

    await app.close();
  });
});

function preview(app: FastifyInstance, query = '') {
  return app.inject({ method: 'GET', url: `/api/projects/${PROJECT_ID}/git/discard-preview${query}` });
}

describe('GET /projects/:projectId/git/discard-preview', () => {
  it('lists everything a discard would throw away with its fingerprint, and is never cached', async () => {
    const { build, previewDiscard, settledWrites } = buildHarness();
    const app = await build();

    const response = await preview(app);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(PREVIEW);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(settledWrites).toHaveBeenCalledWith(PROJECT_ID, expect.any(Number));
    expect(previewDiscard).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID });
    await app.close();
  });

  it('lists what restoring one file from a commit would overwrite', async () => {
    const { build, previewDiscard } = buildHarness();
    const app = await build();

    const response = await preview(app, '?path=docs%2Fa.adoc&commit=abc1234');

    expect(response.statusCode).toBe(200);
    expect(previewDiscard).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      actorId: ACTOR_ID,
      restore: { path: 'docs/a.adoc', fromCommit: 'abc1234' },
    });
    await app.close();
  });

  it('rejects a path without a commit and a commit without a path with 400', async () => {
    const { build, previewDiscard } = buildHarness();
    const app = await build();

    const onlyPath = await preview(app, '?path=a.adoc');
    const onlyCommit = await preview(app, '?commit=abc1234');

    expect(onlyPath.statusCode).toBe(400);
    expect(onlyCommit.statusCode).toBe(400);
    expect(previewDiscard).not.toHaveBeenCalled();
    await app.close();
  });

  it.each(['viewer', null])('answers 403 to a caller whose role is %s, without calling the worker', async (role) => {
    const { build, previewDiscard } = buildHarness({ role });
    const app = await build();

    const response = await preview(app);

    expect(response.statusCode).toBe(403);
    expect(previewDiscard).not.toHaveBeenCalled();
    await app.close();
  });

  it('answers 404 for a project with no connected repository', async () => {
    const { build } = buildHarness({ previewResult: { ok: false, error: 'RepositoryNotConnectedError' } });
    const app = await build();

    const response = await preview(app);

    expect(response.statusCode).toBe(404);
    await app.close();
  });

  it('answers 409 changes_not_settled rather than an incomplete list, whether a write or an edit is still pending', async () => {
    const writing = buildHarness({ settled: false });
    const unsaved = buildHarness({ previewResult: { ok: false, error: 'ChangesNotSettledError' } });
    const writingApp = await writing.build();
    const unsavedApp = await unsaved.build();

    const whileWriting = await preview(writingApp);
    const whileUnsaved = await preview(unsavedApp);

    for (const response of [whileWriting, whileUnsaved]) {
      expect(response.statusCode).toBe(409);
      expect(response.json().error.code).toBe('changes_not_settled');
    }
    expect(writing.previewDiscard).not.toHaveBeenCalled();
    await writingApp.close();
    await unsavedApp.close();
  });

  it('answers 502 when the worker is unreachable', async () => {
    const { build } = buildHarness({ clientError: new GitWorkerTransportError('boom') });
    const app = await build();

    const response = await preview(app);

    expect(response.statusCode).toBe(502);
    await app.close();
  });
});
