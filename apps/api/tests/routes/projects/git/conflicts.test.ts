import Fastify, { type FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { GitWorkerTransportError } from '@asciidocollab/infrastructure';
import {
  gitConflictsRoutes,
  toConflictListDto,
  toConflictStagesDto,
  validateConflictPath,
} from '../../../../src/routes/projects/git/conflicts';
import { errorHandler } from '../../../../src/plugins/error-handler';

jest.mock('../../../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _reply: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => ACTOR_ID),
}));

const ACTOR_ID = '550e8400-e29b-41d4-a716-446655440001';
const PROJECT_ID = '550e8400-e29b-41d4-a716-446655440002';

describe('toConflictListDto (pure helper)', () => {
  it('maps the sync-RPC conflict-list payload straight to the wire shape', () => {
    const dto = toConflictListDto({
      operationId: 'op-1',
      operationKind: 'BRANCH_SWITCH',
      targetBranch: 'feature',
      files: [
        { path: 'docs/a.adoc', isBinary: false, resolved: true },
        { path: 'assets/logo.png', isBinary: true, resolved: false },
      ],
    });
    expect(dto).toEqual({
      inProgress: true,
      operationId: 'op-1',
      operationKind: 'BRANCH_SWITCH',
      targetBranch: 'feature',
      files: [
        { path: 'docs/a.adoc', isBinary: false, resolved: true },
        { path: 'assets/logo.png', isBinary: true, resolved: false },
      ],
    });
  });
});

describe('toConflictStagesDto (pure helper)', () => {
  it('maps the sync-RPC stages payload straight to the wire shape', () => {
    expect(toConflictStagesDto({ base: 'b', ours: 'o', theirs: 't', isBinary: false, version: 'v1' })).toEqual({
      base: 'b',
      ours: 'o',
      theirs: 't',
      isBinary: false,
      version: 'v1',
    });
  });

  it('preserves a null base (add/add conflict)', () => {
    expect(toConflictStagesDto({ base: null, ours: 'o', theirs: 't', isBinary: false, version: 'v1' }).base).toBeNull();
  });
});

describe('validateConflictPath (pure helper)', () => {
  // The path arrives already decoded (from the query string or the body), so it is validated, never
  // decoded a second time.

  it('accepts an already-decoded relative path unchanged', () => {
    expect(validateConflictPath('docs/a b.adoc')).toBe('docs/a b.adoc');
  });

  it('accepts a path containing a literal percent character (it was already decoded once)', () => {
    expect(validateConflictPath('50%_done.adoc')).toBe('50%_done.adoc');
  });

  it('rejects an empty path', () => {
    expect(validateConflictPath('')).toBeNull();
  });

  it('rejects an absolute path', () => {
    expect(validateConflictPath('/etc/passwd')).toBeNull();
  });

  it('rejects a path with a leading backslash', () => {
    expect(validateConflictPath(String.raw`\etc\passwd`)).toBeNull();
  });

  it('rejects a path containing a forward-slash traversal segment', () => {
    expect(validateConflictPath('../../etc/passwd')).toBeNull();
    expect(validateConflictPath('docs/../../../etc/passwd')).toBeNull();
  });

  it('rejects a path containing an interior backslash traversal segment', () => {
    expect(validateConflictPath(String.raw`foo\..\bar`)).toBeNull();
    expect(validateConflictPath(String.raw`..\..\x`)).toBeNull();
  });
});

/** A valid project path longer than the 100 characters Fastify's router allows a route parameter. */
const LONG_PATH = `${'deeply-nested-chapter-folder/'.repeat(8)}a conflicting file.adoc`;

interface HarnessOptions {
  /** The caller's role on `PROJECT_ID`, or null for "not a member". */
  role?: string | null;
  client?: {
    listConflicts?: jest.Mock;
    getConflictStages?: jest.Mock;
    resolveConflict?: jest.Mock;
  };
}

function buildHarness(options: HarnessOptions = {}) {
  const { role = 'editor', client = {} } = options;

  const listConflicts =
    client.listConflicts ??
    jest.fn(async () => ({ ok: true, data: { operationId: 'op-1', operationKind: 'BRANCH_SWITCH', targetBranch: 'feature', files: [{ path: 'docs/a.adoc', isBinary: false, resolved: false }] } }));
  const getConflictStages =
    client.getConflictStages ??
    jest.fn(async () => ({ ok: true, data: { base: 'b', ours: 'o', theirs: 't', isBinary: false, version: 'v1' } }));
  const resolveConflict = client.resolveConflict ?? jest.fn(async () => ({ ok: true, data: { resolved: true } }));

  const app = Fastify();
  app.setErrorHandler(errorHandler);

  const build = async (): Promise<FastifyInstance> => {
    await app.register(rateLimit, { global: false });
    app.decorate('config', { git: { rateLimitMax: 20, rateLimitWindow: 60_000 } } as never);
    app.decorate('repos', {
      projectMember: {
        findByCompositeKey: jest.fn(async () => (role === null ? null : { role: { value: role } })),
      },
      auditLog: { save: jest.fn() },
    } as never);
    app.decorate('stores', { gitWorkerClient: { listConflicts, getConflictStages, resolveConflict } } as never);
    await app.register(gitConflictsRoutes);
    await app.ready();
    return app;
  };

  return { build, listConflicts, getConflictStages, resolveConflict };
}

function getConflicts(app: FastifyInstance, projectId: string) {
  return app.inject({ method: 'GET', url: `/api/projects/${projectId}/git/conflicts` });
}

function getConflictStagesAt(app: FastifyInstance, projectId: string, encodedPath: string) {
  return app.inject({ method: 'GET', url: `/api/projects/${projectId}/git/conflicts/stages?path=${encodedPath}` });
}

function postResolve(app: FastifyInstance, projectId: string, path: string, body: Record<string, unknown>) {
  return app.inject({ method: 'POST', url: `/api/projects/${projectId}/git/conflicts/resolve`, payload: { path, ...body } });
}

describe('GET /projects/:projectId/git/conflicts', () => {
  it('returns 200 with the conflict list for a viewer-tier member', async () => {
    const { build, listConflicts } = buildHarness({ role: 'viewer' });
    const app = await build();

    const response = await getConflicts(app, PROJECT_ID);

    expect(response.statusCode).toBe(200);
    // The kind of operation that paused rides along, so the panel words its labels right at once.
    expect(response.json()).toEqual({
      inProgress: true,
      operationId: 'op-1',
      operationKind: 'BRANCH_SWITCH',
      targetBranch: 'feature',
      files: [{ path: 'docs/a.adoc', isBinary: false, resolved: false }],
    });
    expect(listConflicts).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID });

    await app.close();
  });

  it('answers 403 for a non-member and never calls the worker client', async () => {
    const { build, listConflicts } = buildHarness({ role: null });
    const app = await build();

    const response = await getConflicts(app, PROJECT_ID);

    expect(response.statusCode).toBe(403);
    expect(listConflicts).not.toHaveBeenCalled();

    await app.close();
  });

  it('answers 200 with nothing in progress when no operation is paused on conflicts, the normal state', async () => {
    const { build } = buildHarness({
      role: 'viewer',
      client: { listConflicts: jest.fn(async () => ({ ok: false, error: 'NoConflictInProgressError' })) },
    });
    const app = await build();

    const response = await getConflicts(app, PROJECT_ID);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ inProgress: false, files: [] });

    await app.close();
  });

  it('answers 404 for a project that does not exist', async () => {
    const { build } = buildHarness({
      role: 'viewer',
      client: { listConflicts: jest.fn(async () => ({ ok: false, error: 'ProjectNotFoundError' })) },
    });
    const app = await build();

    const response = await getConflicts(app, PROJECT_ID);

    expect(response.statusCode).toBe(404);

    await app.close();
  });

  it('answers 502 when the worker is unreachable', async () => {
    const { build } = buildHarness({
      role: 'viewer',
      client: {
        listConflicts: jest.fn(async () => {
          throw new GitWorkerTransportError('boom');
        }),
      },
    });
    const app = await build();

    const response = await getConflicts(app, PROJECT_ID);

    expect(response.statusCode).toBe(502);
    expect(response.json().error.code).toBe('git_worker_unavailable');

    await app.close();
  });
});

describe('GET /projects/:projectId/git/conflicts/stages', () => {
  it('returns 200 with the decoded path forwarded to the worker', async () => {
    const { build, getConflictStages } = buildHarness({ role: 'viewer' });
    const app = await build();

    const response = await getConflictStagesAt(app, PROJECT_ID, encodeURIComponent('docs/a b.adoc'));

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ base: 'b', ours: 'o', theirs: 't', isBinary: false, version: 'v1' });
    expect(getConflictStages).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      actorId: ACTOR_ID,
      path: 'docs/a b.adoc',
    });

    await app.close();
  });

  it('reads the versions of a file whose path is far longer than a route parameter may be', async () => {
    const { build, getConflictStages } = buildHarness({ role: 'viewer' });
    const app = await build();

    const response = await getConflictStagesAt(app, PROJECT_ID, encodeURIComponent(LONG_PATH));

    expect(LONG_PATH.length).toBeGreaterThan(200);
    expect(response.statusCode).toBe(200);
    expect(getConflictStages).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID, path: LONG_PATH });

    await app.close();
  });

  it('answers 400 when no path is named', async () => {
    const { build, getConflictStages } = buildHarness({ role: 'viewer' });
    const app = await build();

    const response = await app.inject({ method: 'GET', url: `/api/projects/${PROJECT_ID}/git/conflicts/stages` });

    expect(response.statusCode).toBe(400);
    expect(getConflictStages).not.toHaveBeenCalled();

    await app.close();
  });

  it('accepts a filename containing a literal percent character instead of double-decoding it (regression)', async () => {
    const { build, getConflictStages } = buildHarness({ role: 'viewer' });
    const app = await build();

    // The client sends the literal '%' percent-encoded as '%25', and Fastify decodes it once. A
    // second decode would throw on the bare '%' and answer 400 for a valid path.
    const response = await getConflictStagesAt(app, PROJECT_ID, '50%25_done.adoc');

    expect(response.statusCode).toBe(200);
    expect(getConflictStages).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      actorId: ACTOR_ID,
      path: '50%_done.adoc',
    });

    await app.close();
  });

  it('answers 400 for a traversal path and never calls the worker client', async () => {
    const { build, getConflictStages } = buildHarness({ role: 'viewer' });
    const app = await build();

    const response = await getConflictStagesAt(app, PROJECT_ID, encodeURIComponent('../../etc/passwd'));

    expect(response.statusCode).toBe(400);
    expect(getConflictStages).not.toHaveBeenCalled();

    await app.close();
  });

  it('answers 403 for a non-member and never calls the worker client', async () => {
    const { build, getConflictStages } = buildHarness({ role: null });
    const app = await build();

    const response = await getConflictStagesAt(app, PROJECT_ID, encodeURIComponent('docs/a.adoc'));

    expect(response.statusCode).toBe(403);
    expect(getConflictStages).not.toHaveBeenCalled();

    await app.close();
  });

  it('maps GitConflictNotFoundError to 422', async () => {
    const { build } = buildHarness({
      role: 'viewer',
      client: { getConflictStages: jest.fn(async () => ({ ok: false, error: 'GitConflictNotFoundError' })) },
    });
    const app = await build();

    const response = await getConflictStagesAt(app, PROJECT_ID, encodeURIComponent('docs/a.adoc'));

    expect(response.statusCode).toBe(422);

    await app.close();
  });

  it('answers 502 when the worker is unreachable', async () => {
    const { build } = buildHarness({
      role: 'viewer',
      client: {
        getConflictStages: jest.fn(async () => {
          throw new GitWorkerTransportError('boom');
        }),
      },
    });
    const app = await build();

    const response = await getConflictStagesAt(app, PROJECT_ID, encodeURIComponent('docs/a.adoc'));

    expect(response.statusCode).toBe(502);

    await app.close();
  });
});

describe('POST /projects/:projectId/git/conflicts/resolve', () => {
  it('returns 200 {resolved:true} for an editor choosing ours', async () => {
    const { build, resolveConflict } = buildHarness({ role: 'editor' });
    const app = await build();

    const response = await postResolve(app, PROJECT_ID, 'docs/a.adoc', { resolution: 'ours' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ resolved: true });
    expect(resolveConflict).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      actorId: ACTOR_ID,
      path: 'docs/a.adoc',
      resolution: 'ours',
    });

    await app.close();
  });

  it('resolves a file whose path is far longer than a route parameter may be', async () => {
    const { build, resolveConflict } = buildHarness({ role: 'editor' });
    const app = await build();

    const response = await postResolve(app, PROJECT_ID, LONG_PATH, { resolution: 'theirs' });

    expect(response.statusCode).toBe(200);
    expect(resolveConflict).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      actorId: ACTOR_ID,
      path: LONG_PATH,
      resolution: 'theirs',
    });

    await app.close();
  });

  it('forwards mergedContent when resolution is merged', async () => {
    const { build, resolveConflict } = buildHarness({ role: 'editor' });
    const app = await build();

    const response = await postResolve(app, PROJECT_ID, 'docs/a.adoc', {
      resolution: 'merged',
      mergedContent: 'the merged text',
      stagesVersion: 'v1',
    });

    expect(response.statusCode).toBe(200);
    expect(resolveConflict).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      actorId: ACTOR_ID,
      path: 'docs/a.adoc',
      resolution: 'merged',
      mergedContent: 'the merged text',
      stagesVersion: 'v1',
    });

    await app.close();
  });

  it('answers 409 conflicts_reopened when the merge was made from sides that changed since', async () => {
    const resolveConflict = jest.fn(async () => ({ ok: false, error: 'ConflictsReopenedError' }));
    const { build } = buildHarness({ role: 'editor', client: { resolveConflict } });
    const app = await build();

    const response = await postResolve(app, PROJECT_ID, 'docs/a.adoc', {
      resolution: 'merged',
      mergedContent: 'the merged text',
      stagesVersion: 'stale',
    });

    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('conflicts_reopened');
    await app.close();
  });

  it('answers 403 for a viewer and never calls the worker client (denial path, editor-only route)', async () => {
    const { build, resolveConflict } = buildHarness({ role: 'viewer' });
    const app = await build();

    const response = await postResolve(app, PROJECT_ID, 'docs/a.adoc', { resolution: 'ours' });

    expect(response.statusCode).toBe(403);
    expect(resolveConflict).not.toHaveBeenCalled();

    await app.close();
  });

  it('answers 403 for a non-member and never calls the worker client', async () => {
    const { build, resolveConflict } = buildHarness({ role: null });
    const app = await build();

    const response = await postResolve(app, PROJECT_ID, 'docs/a.adoc', { resolution: 'ours' });

    expect(response.statusCode).toBe(403);
    expect(resolveConflict).not.toHaveBeenCalled();

    await app.close();
  });

  it('answers 422 for an unrecognised resolution and never calls the worker client', async () => {
    const { build, resolveConflict } = buildHarness({ role: 'editor' });
    const app = await build();

    const response = await postResolve(app, PROJECT_ID, 'docs/a.adoc', { resolution: 'bogus' });

    expect(response.statusCode).toBe(422);
    expect(resolveConflict).not.toHaveBeenCalled();

    await app.close();
  });

  it('answers 400 for a traversal path and never calls the worker client', async () => {
    const { build, resolveConflict } = buildHarness({ role: 'editor' });
    const app = await build();

    const response = await postResolve(app, PROJECT_ID, '../../etc/passwd', { resolution: 'ours' });

    expect(response.statusCode).toBe(400);
    expect(resolveConflict).not.toHaveBeenCalled();

    await app.close();
  });

  it('maps InvalidResolutionError (e.g. merged without content) to 422', async () => {
    const { build } = buildHarness({
      role: 'editor',
      client: { resolveConflict: jest.fn(async () => ({ ok: false, error: 'InvalidResolutionError' })) },
    });
    const app = await build();

    const response = await postResolve(app, PROJECT_ID, 'docs/a.adoc', { resolution: 'merged' });

    expect(response.statusCode).toBe(422);

    await app.close();
  });

  it('answers 502 when the worker is unreachable', async () => {
    const { build } = buildHarness({
      role: 'editor',
      client: {
        resolveConflict: jest.fn(async () => {
          throw new GitWorkerTransportError('boom');
        }),
      },
    });
    const app = await build();

    const response = await postResolve(app, PROJECT_ID, 'docs/a.adoc', { resolution: 'ours' });

    expect(response.statusCode).toBe(502);

    await app.close();
  });

  it('answers 429 once the caller has spent the git rate limit', async () => {
    const resolveConflict = jest.fn(async () => ({ ok: true, data: { resolved: true } }));
    const app = Fastify();
    app.setErrorHandler(errorHandler);
    await app.register(rateLimit, { global: false });
    app.decorate('config', { git: { rateLimitMax: 1, rateLimitWindow: 60_000 } } as never);
    app.decorate('repos', {
      projectMember: { findByCompositeKey: jest.fn(async () => ({ role: { value: 'editor' } })) },
      auditLog: { save: jest.fn() },
    } as never);
    app.decorate('stores', {
      gitWorkerClient: { listConflicts: jest.fn(), getConflictStages: jest.fn(), resolveConflict },
    } as never);
    await app.register(gitConflictsRoutes);
    await app.ready();

    const first = await postResolve(app, PROJECT_ID, 'docs/a.adoc', { resolution: 'ours' });
    const second = await postResolve(app, PROJECT_ID, 'docs/a.adoc', { resolution: 'ours' });

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(429);

    await app.close();
  });
});
