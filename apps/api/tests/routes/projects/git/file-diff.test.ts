import Fastify, { type FastifyInstance } from 'fastify';
import type {
  GitWorkerClient,
  GitWorkerResult,
  GitWorkerChangedFilesData,
  GitWorkerFileDiffData,
} from '@asciidocollab/infrastructure';
import { GitWorkerTransportError } from '@asciidocollab/infrastructure';
import { gitFileDiffRoutes } from '../../../../src/routes/projects/git/file-diff';
import { errorHandler } from '../../../../src/plugins/error-handler';

jest.mock('../../../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _reply: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => ACTOR_ID),
}));

const ACTOR_ID = '550e8400-e29b-41d4-a716-446655440001';
const PROJECT_ID = '550e8400-e29b-41d4-a716-446655440002';
const COMMIT = 'a94a8fe5ccb19ba61c4c0873d391e987982fbbd3';

const CHANGED: GitWorkerChangedFilesData = {
  files: [
    { path: 'guide.adoc', status: 'modified' },
    { path: 'new.adoc', oldPath: 'old.adoc', status: 'renamed' },
  ],
};

const FILE_DIFF: GitWorkerFileDiffData = {
  path: 'guide.adoc',
  status: 'modified',
  oldContent: '= Guide\n',
  newContent: '= The guide\n',
  isBinary: false,
  tooLarge: false,
};

function resolving<T>(result: GitWorkerResult<T>) {
  return jest.fn(async () => result);
}

function buildServer(options: { role?: string | null; client?: Partial<GitWorkerClient> } = {}): FastifyInstance {
  const { role = 'viewer', client = {} } = options;
  const instance = Fastify();
  instance.setErrorHandler(errorHandler);
  instance.decorate('repos', {
    projectMember: {
      findByCompositeKey: jest.fn(async () => (role === null ? null : { role: { value: role } })),
    },
  } as never);
  instance.decorate('stores', {
    gitWorkerClient: {
      listChangedFiles: resolving({ ok: true, data: CHANGED }),
      getFileDiff: resolving({ ok: true, data: FILE_DIFF }),
      ...client,
    },
  } as never);
  return instance;
}

async function start(options: { role?: string | null; client?: Partial<GitWorkerClient> } = {}) {
  const instance = buildServer(options);
  await instance.register(gitFileDiffRoutes);
  return instance;
}

function getChanges(app: FastifyInstance, query = '') {
  return app.inject({ method: 'GET', url: `/api/projects/${PROJECT_ID}/git/changes${query}` });
}

function getFileDiff(app: FastifyInstance, query = '') {
  return app.inject({ method: 'GET', url: `/api/projects/${PROJECT_ID}/git/file-diff${query}` });
}

describe('GET /projects/:projectId/git/changes', () => {
  test("returns 200 with a commit's changed files for a viewer-tier member", async () => {
    const listChangedFiles = resolving({ ok: true, data: CHANGED });
    const app = await start({ client: { listChangedFiles } });

    const response = await getChanges(app, `?commit=${COMMIT}`);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      files: [
        { path: 'guide.adoc', status: 'modified' },
        { path: 'new.adoc', oldPath: 'old.adoc', status: 'renamed' },
      ],
    });
    expect(listChangedFiles).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID, commit: COMMIT });
    await app.close();
  });

  test('lists the working tree when no commit is given', async () => {
    const listChangedFiles = resolving({ ok: true, data: { files: [] } });
    const app = await start({ client: { listChangedFiles } });

    const response = await getChanges(app);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ files: [] });
    expect(listChangedFiles).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID });
    await app.close();
  });

  test('reports a status the contract does not know as modified rather than passing it through', async () => {
    const app = await start({
      client: { listChangedFiles: resolving({ ok: true, data: { files: [{ path: 'x', status: 'exploded' }] } }) },
    });

    const response = await getChanges(app);

    expect(response.json()).toEqual({ files: [{ path: 'x', status: 'modified' }] });
    await app.close();
  });

  test('rejects a commit that is not a bare hash with 400, without calling the worker', async () => {
    const listChangedFiles = resolving({ ok: true, data: CHANGED });
    const app = await start({ client: { listChangedFiles } });

    const response = await getChanges(app, '?commit=HEAD~1');

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('invalid_commit');
    expect(listChangedFiles).not.toHaveBeenCalled();
    await app.close();
  });

  test('gates BEFORE calling the worker: a non-member gets 403', async () => {
    const listChangedFiles = resolving({ ok: true, data: CHANGED });
    const app = await start({ role: null, client: { listChangedFiles } });

    const response = await getChanges(app, `?commit=${COMMIT}`);

    expect(response.statusCode).toBe(403);
    expect(listChangedFiles).not.toHaveBeenCalled();
    await app.close();
  });

  test('maps RepositoryNotConnectedError to 404', async () => {
    const app = await start({
      client: { listChangedFiles: resolving({ ok: false, error: 'RepositoryNotConnectedError' }) },
    });

    const response = await getChanges(app, `?commit=${COMMIT}`);

    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('repository_not_connected');
    await app.close();
  });

  test('maps an unknown commit (GitCommandFailedError) to 500 git_command_failed', async () => {
    const app = await start({ client: { listChangedFiles: resolving({ ok: false, error: 'GitCommandFailedError' }) } });

    const response = await getChanges(app, `?commit=${COMMIT}`);

    expect(response.statusCode).toBe(500);
    expect(response.json().error.code).toBe('git_command_failed');
    await app.close();
  });

  test('maps a thrown GitWorkerTransportError to 502 without leaking transport internals', async () => {
    const app = await start({
      client: {
        listChangedFiles: jest.fn(async () => {
          throw new GitWorkerTransportError('request to /internal/git/changes failed: secret-squirrel');
        }),
      },
    });

    const response = await getChanges(app);

    expect(response.statusCode).toBe(502);
    expect(JSON.stringify(response.json())).not.toContain('secret-squirrel');
    await app.close();
  });
});

describe('GET /projects/:projectId/git/file-diff', () => {
  test("returns 200 with both full texts of a commit's file", async () => {
    const getFileDiffMock = resolving({ ok: true, data: FILE_DIFF });
    const app = await start({ client: { getFileDiff: getFileDiffMock } });

    const response = await getFileDiff(app, `?path=guide.adoc&commit=${COMMIT}`);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(FILE_DIFF);
    expect(getFileDiffMock).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      actorId: ACTOR_ID,
      path: 'guide.adoc',
      commit: COMMIT,
    });
    await app.close();
  });

  test("strips the file tree's leading slash from both paths and passes a rename's previous path", async () => {
    const getFileDiffMock = resolving({
      ok: true,
      data: { ...FILE_DIFF, path: 'new.adoc', oldPath: 'old.adoc', status: 'renamed' },
    });
    const app = await start({ client: { getFileDiff: getFileDiffMock } });

    const response = await getFileDiff(app, '?path=%2Fnew.adoc&oldPath=%2Fold.adoc');

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ path: 'new.adoc', oldPath: 'old.adoc', status: 'renamed' });
    expect(getFileDiffMock).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      actorId: ACTOR_ID,
      path: 'new.adoc',
      oldPath: 'old.adoc',
    });
    await app.close();
  });

  test('carries the binary and too-large flags through', async () => {
    const app = await start({
      client: {
        getFileDiff: resolving({
          ok: true,
          data: { ...FILE_DIFF, oldContent: '', newContent: '', isBinary: true, tooLarge: true },
        }),
      },
    });

    const response = await getFileDiff(app, '?path=logo.png');

    expect(response.json()).toMatchObject({ isBinary: true, tooLarge: true, oldContent: '', newContent: '' });
    await app.close();
  });

  test('rejects a missing path with 400, without calling the worker', async () => {
    const getFileDiffMock = resolving({ ok: true, data: FILE_DIFF });
    const app = await start({ client: { getFileDiff: getFileDiffMock } });

    const response = await getFileDiff(app);

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('missing_path');
    expect(getFileDiffMock).not.toHaveBeenCalled();
    await app.close();
  });

  test.each([
    ['a path', '?path=%2F..%2Fetc%2Fpasswd'],
    ['a previous path', '?path=a.adoc&oldPath=..%2Fx.adoc'],
  ])('rejects %s that climbs out of the repository with 400', async (_label, query) => {
    const getFileDiffMock = resolving({ ok: true, data: FILE_DIFF });
    const app = await start({ client: { getFileDiff: getFileDiffMock } });

    const response = await getFileDiff(app, query);

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('invalid_path');
    expect(getFileDiffMock).not.toHaveBeenCalled();
    await app.close();
  });

  test('rejects a commit that is not a bare hash with 400', async () => {
    const getFileDiffMock = resolving({ ok: true, data: FILE_DIFF });
    const app = await start({ client: { getFileDiff: getFileDiffMock } });

    const response = await getFileDiff(app, '?path=a.adoc&commit=--output%3D%2Ftmp%2Fx');

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('invalid_commit');
    expect(getFileDiffMock).not.toHaveBeenCalled();
    await app.close();
  });

  test('gates BEFORE calling the worker: a non-member gets 403', async () => {
    const getFileDiffMock = resolving({ ok: true, data: FILE_DIFF });
    const app = await start({ role: null, client: { getFileDiff: getFileDiffMock } });

    const response = await getFileDiff(app, '?path=a.adoc');

    expect(response.statusCode).toBe(403);
    expect(getFileDiffMock).not.toHaveBeenCalled();
    await app.close();
  });

  test('maps RepositoryNotConnectedError to 404', async () => {
    const app = await start({ client: { getFileDiff: resolving({ ok: false, error: 'RepositoryNotConnectedError' }) } });

    const response = await getFileDiff(app, '?path=a.adoc');

    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('repository_not_connected');
    await app.close();
  });

  test('maps a file on neither side of the change (ValidationError) to 400', async () => {
    const app = await start({ client: { getFileDiff: resolving({ ok: false, error: 'ValidationError' }) } });

    const response = await getFileDiff(app, '?path=a.adoc');

    expect(response.statusCode).toBe(400);
    await app.close();
  });

  test('maps a thrown GitWorkerTransportError to 502', async () => {
    const app = await start({
      client: {
        getFileDiff: jest.fn(async () => {
          throw new GitWorkerTransportError('boom');
        }),
      },
    });

    const response = await getFileDiff(app, '?path=a.adoc');

    expect(response.statusCode).toBe(502);
    await app.close();
  });
});
