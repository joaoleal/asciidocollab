import Fastify, { type FastifyInstance } from 'fastify';
import type { GitWorkerClient, GitWorkerResult, GitWorkerHistoryData } from '@asciidocollab/infrastructure';
import { GitWorkerTransportError } from '@asciidocollab/infrastructure';
import { HISTORY_FILTER_MAX_LENGTH, HISTORY_PAGE_SIZE_MAX } from '@asciidocollab/domain';
import { gitHistoryRoutes } from '../../../../src/routes/projects/git/history';
import { errorHandler } from '../../../../src/plugins/error-handler';

jest.mock('../../../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _reply: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => ACTOR_ID),
}));

const ACTOR_ID = '550e8400-e29b-41d4-a716-446655440001';
const PROJECT_ID = '550e8400-e29b-41d4-a716-446655440002';

function historyData(overrides: Partial<GitWorkerHistoryData> = {}): GitWorkerHistoryData {
  return {
    commits: [
      { hash: 'abc123', message: 'Initial commit', authorUserId: ACTOR_ID, authorName: 'Admin User', authoredAt: '2026-01-01T00:00:00.000Z' },
    ],
    nextCursor: null,
    ...overrides,
  };
}

/** Builds a `getHistory` fake resolving (or, for a transport failure, rejecting) with a fixed result. */
function mockGetHistory(result: GitWorkerResult<GitWorkerHistoryData>) {
  return jest.fn(async () => result);
}

function buildServer(options: { role?: string | null; client?: Partial<GitWorkerClient> }): FastifyInstance {
  const { role = 'viewer', client = {} } = options;
  const instance = Fastify();
  instance.setErrorHandler(errorHandler);
  instance.decorate('repos', {
    projectMember: {
      findByCompositeKey: jest.fn(async () => (role === null ? null : { role: { value: role } })),
    },
    auditLog: { save: jest.fn() },
  } as never);
  instance.decorate('stores', {
    gitWorkerClient: {
      getHistory: mockGetHistory({ ok: true, data: historyData() }),
      ...client,
    },
  } as never);
  return instance;
}

async function register(instance: FastifyInstance) {
  await instance.register(gitHistoryRoutes);
  return instance;
}

function getHistory(app: FastifyInstance, projectId: string, query = '') {
  return app.inject({ method: 'GET', url: `/api/projects/${projectId}/git/history${query}` });
}

describe('GET /projects/:projectId/git/history', () => {
  test('returns 200 with the mapped commits for a viewer-tier member', async () => {
    const instance = await register(buildServer({ role: 'viewer' }));

    const response = await getHistory(instance, PROJECT_ID);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      commits: [
        { hash: 'abc123', message: 'Initial commit', authorUserId: ACTOR_ID, authorName: 'Admin User', authoredAt: '2026-01-01T00:00:00.000Z' },
      ],
      nextCursor: null,
    });

    await instance.close();
  });

  test('omits authorUserId for an unmapped commit author, keeping the name git recorded', async () => {
    const instance = await register(
      buildServer({
        role: 'viewer',
        client: {
          getHistory: mockGetHistory({
            ok: true,
            data: historyData({ commits: [{ hash: 'e4f5a6b', message: 'Imported', authorName: 'Omar Reviewer', authoredAt: '2026-01-02T00:00:00.000Z' }] }),
          }),
        },
      }),
    );

    const response = await getHistory(instance, PROJECT_ID);

    expect(response.statusCode).toBe(200);
    expect(response.json().commits[0].authorUserId).toBeUndefined();
    expect(response.json().commits[0].authorName).toBe('Omar Reviewer');

    await instance.close();
  });

  test('passes path and limit query params through to the worker call', async () => {
    const getHistoryMock = mockGetHistory({ ok: true, data: historyData() });
    const instance = await register(buildServer({ role: 'viewer', client: { getHistory: getHistoryMock } }));

    await getHistory(instance, PROJECT_ID, '?path=chapters/intro.adoc&limit=5');

    expect(getHistoryMock).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      actorId: ACTOR_ID,
      path: 'chapters/intro.adoc',
      limit: 5,
    });

    await instance.close();
  });

  test('calls the worker with neither path nor limit when the query is empty', async () => {
    const getHistoryMock = mockGetHistory({ ok: true, data: historyData() });
    const instance = await register(buildServer({ role: 'viewer', client: { getHistory: getHistoryMock } }));

    await getHistory(instance, PROJECT_ID);

    expect(getHistoryMock).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID });

    await instance.close();
  });

  test('rejects a non-numeric limit with 400, without calling the worker', async () => {
    const getHistoryMock = mockGetHistory({ ok: true, data: historyData() });
    const instance = await register(buildServer({ role: 'viewer', client: { getHistory: getHistoryMock } }));

    const response = await getHistory(instance, PROJECT_ID, '?limit=abc');

    expect(response.statusCode).toBe(400);
    expect(getHistoryMock).not.toHaveBeenCalled();

    await instance.close();
  });

  test('rejects a negative limit with 400, without calling the worker', async () => {
    const getHistoryMock = mockGetHistory({ ok: true, data: historyData() });
    const instance = await register(buildServer({ role: 'viewer', client: { getHistory: getHistoryMock } }));

    const response = await getHistory(instance, PROJECT_ID, '?limit=-1');

    expect(response.statusCode).toBe(400);
    expect(getHistoryMock).not.toHaveBeenCalled();

    await instance.close();
  });

  test('rejects a zero limit with 400, without calling the worker', async () => {
    const getHistoryMock = mockGetHistory({ ok: true, data: historyData() });
    const instance = await register(buildServer({ role: 'viewer', client: { getHistory: getHistoryMock } }));

    const response = await getHistory(instance, PROJECT_ID, '?limit=0');

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('invalid_limit');
    expect(getHistoryMock).not.toHaveBeenCalled();

    await instance.close();
  });

  test('rejects an empty-string limit with 400, without calling the worker', async () => {
    const getHistoryMock = mockGetHistory({ ok: true, data: historyData() });
    const instance = await register(buildServer({ role: 'viewer', client: { getHistory: getHistoryMock } }));

    const response = await getHistory(instance, PROJECT_ID, '?limit=');

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('invalid_limit');
    expect(getHistoryMock).not.toHaveBeenCalled();

    await instance.close();
  });

  test('rejects a fractional limit with 400, without calling the worker', async () => {
    const getHistoryMock = mockGetHistory({ ok: true, data: historyData() });
    const instance = await register(buildServer({ role: 'viewer', client: { getHistory: getHistoryMock } }));

    const response = await getHistory(instance, PROJECT_ID, '?limit=2.5');

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('invalid_limit');
    expect(getHistoryMock).not.toHaveBeenCalled();

    await instance.close();
  });

  test('returns the next page cursor the worker reported', async () => {
    const nextCursor = `${'a'.repeat(40)}.50`;
    const instance = await register(
      buildServer({ role: 'viewer', client: { getHistory: mockGetHistory({ ok: true, data: historyData({ nextCursor }) }) } }),
    );

    const response = await getHistory(instance, PROJECT_ID);

    expect(response.statusCode).toBe(200);
    expect(response.json().nextCursor).toBe(nextCursor);

    await instance.close();
  });

  test('passes a cursor and the message/author filters through to the worker call', async () => {
    const getHistoryMock = mockGetHistory({ ok: true, data: historyData() });
    const instance = await register(buildServer({ role: 'viewer', client: { getHistory: getHistoryMock } }));
    const cursor = `${'b'.repeat(40)}.100`;

    const response = await getHistory(instance, PROJECT_ID, `?cursor=${cursor}&message=fix%20typo&author=alice`);

    expect(response.statusCode).toBe(200);
    expect(getHistoryMock).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      actorId: ACTOR_ID,
      cursor,
      messageFilter: 'fix typo',
      authorFilter: 'alice',
    });

    await instance.close();
  });

  test('caps a page size above the ceiling before calling the worker', async () => {
    const getHistoryMock = mockGetHistory({ ok: true, data: historyData() });
    const instance = await register(buildServer({ role: 'viewer', client: { getHistory: getHistoryMock } }));

    await getHistory(instance, PROJECT_ID, '?limit=100000');

    expect(getHistoryMock).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID, limit: HISTORY_PAGE_SIZE_MAX });

    await instance.close();
  });

  test.each([
    ['an option-shaped cursor', '--all'],
    ['a ref name with an offset', 'HEAD.50'],
    ['an abbreviated hash', 'abc1234.50'],
    ['an empty cursor', ''],
  ])('rejects %s with 400 invalid_cursor, without calling the worker', async (_label, cursor) => {
    const getHistoryMock = mockGetHistory({ ok: true, data: historyData() });
    const instance = await register(buildServer({ role: 'viewer', client: { getHistory: getHistoryMock } }));

    const response = await getHistory(instance, PROJECT_ID, `?cursor=${encodeURIComponent(cursor)}`);

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('invalid_cursor');
    expect(getHistoryMock).not.toHaveBeenCalled();

    await instance.close();
  });

  test.each([
    ['message', `?message=${'x'.repeat(HISTORY_FILTER_MAX_LENGTH + 1)}`],
    ['author', `?author=${'x'.repeat(HISTORY_FILTER_MAX_LENGTH + 1)}`],
    ['message', '?message=line%0Abreak'],
  ])('rejects an over-long or control-character %s filter with 400 invalid_filter, without calling the worker', async (_field, query) => {
    const getHistoryMock = mockGetHistory({ ok: true, data: historyData() });
    const instance = await register(buildServer({ role: 'viewer', client: { getHistory: getHistoryMock } }));

    const response = await getHistory(instance, PROJECT_ID, query);

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('invalid_filter');
    expect(getHistoryMock).not.toHaveBeenCalled();

    await instance.close();
  });

  test('omits a blank filter from the worker call', async () => {
    const getHistoryMock = mockGetHistory({ ok: true, data: historyData() });
    const instance = await register(buildServer({ role: 'viewer', client: { getHistory: getHistoryMock } }));

    await getHistory(instance, PROJECT_ID, '?message=%20%20&author=');

    expect(getHistoryMock).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID });

    await instance.close();
  });

  test('gates BEFORE calling the worker: a non-member gets 403 and the worker is never called', async () => {
    const getHistoryMock = mockGetHistory({ ok: true, data: historyData() });
    const instance = await register(buildServer({ role: null, client: { getHistory: getHistoryMock } }));

    const response = await getHistory(instance, PROJECT_ID);

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('insufficient_role');
    expect(getHistoryMock).not.toHaveBeenCalled();

    await instance.close();
  });

  test('maps a domain refusal (ok:false) through the error helper — RepositoryNotConnectedError -> 404', async () => {
    const instance = await register(
      buildServer({
        role: 'viewer',
        client: { getHistory: mockGetHistory({ ok: false, error: 'RepositoryNotConnectedError' }) },
      }),
    );

    const response = await getHistory(instance, PROJECT_ID);

    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('repository_not_connected');

    await instance.close();
  });

  test('maps a thrown GitWorkerTransportError to 502 without leaking transport internals', async () => {
    const instance = await register(
      buildServer({
        role: 'viewer',
        client: {
          getHistory: jest.fn(async () => {
            throw new GitWorkerTransportError('git-worker request to /internal/git/history failed: secret-squirrel');
          }),
        },
      }),
    );

    const response = await getHistory(instance, PROJECT_ID);

    expect(response.statusCode).toBe(502);
    expect(response.json().error.code).toBe('git_worker_unavailable');
    expect(JSON.stringify(response.json())).not.toContain('secret-squirrel');

    await instance.close();
  });
});
