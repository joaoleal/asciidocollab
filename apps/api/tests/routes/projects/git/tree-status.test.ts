import Fastify, { type FastifyInstance } from 'fastify';
import { FileNode, FileNodeId, FileNodeType, FilePath, ProjectId } from '@asciidocollab/domain';
import type {
  GitWorkerClient,
  GitWorkerPendingChange,
  GitWorkerResult,
  GitWorkerStatusData,
} from '@asciidocollab/infrastructure';
import { GitWorkerTransportError } from '@asciidocollab/infrastructure';
import {
  buildTreeStatus,
  deriveFileGitStatus,
  gitTreeStatusRoutes,
} from '../../../../src/routes/projects/git/tree-status';
import { errorHandler } from '../../../../src/plugins/error-handler';

jest.mock('../../../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _reply: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => ACTOR_ID),
}));

const ACTOR_ID = '550e8400-e29b-41d4-a716-446655440001';
const PROJECT_ID = '550e8400-e29b-41d4-a716-446655440002';
const ROOT_FOLDER_ID = '550e8400-e29b-41d4-a716-446655440010';
const FILE_NODE_ID = '550e8400-e29b-41d4-a716-446655440011';

function statusData(changes: readonly GitWorkerPendingChange[]): GitWorkerStatusData {
  return {
    currentBranch: 'main',
    changes,
    syncStatus: 'UP_TO_DATE',
    provider: 'github',
    defaultBranch: 'main',
    lastKnownRemoteHead: null,
    lastSyncAt: null,
  };
}

function buildFileNode(path: string, id: string): FileNode {
  return new FileNode(
    FileNodeId.create(id),
    ProjectId.create(PROJECT_ID),
    FileNodeId.create(ROOT_FOLDER_ID),
    'doc.adoc',
    FileNodeType.create('file'),
    FilePath.create(path),
  );
}

describe('deriveFileGitStatus (pure helper)', () => {
  test('conflicted takes precedence over everything else', () => {
    expect(deriveFileGitStatus({ path: 'a', changeType: 'removed', state: 'conflicted' })).toBe('conflicted');
  });

  test('untracked takes precedence over changeType/staged', () => {
    expect(deriveFileGitStatus({ path: 'a', changeType: 'removed', state: 'untracked' })).toBe('untracked');
  });

  test('a removed changeType (not conflicted/untracked) maps to removed regardless of staged/unstaged', () => {
    expect(deriveFileGitStatus({ path: 'a', changeType: 'removed', state: 'staged' })).toBe('removed');
    expect(deriveFileGitStatus({ path: 'a', changeType: 'removed', state: 'unstaged' })).toBe('removed');
  });

  test('a rename maps to renamed, staged or not', () => {
    expect(deriveFileGitStatus({ path: 'a', changeType: 'renamed', state: 'staged' })).toBe('renamed');
    expect(deriveFileGitStatus({ path: 'a', changeType: 'renamed', state: 'unstaged' })).toBe('renamed');
  });

  test('a new or copied file maps to added, staged or not', () => {
    expect(deriveFileGitStatus({ path: 'a', changeType: 'added', state: 'staged' })).toBe('added');
    expect(deriveFileGitStatus({ path: 'a', changeType: 'added', state: 'unstaged' })).toBe('added');
    expect(deriveFileGitStatus({ path: 'a', changeType: 'copied', state: 'staged' })).toBe('added');
  });

  test('an edit maps to modified, staged or not', () => {
    expect(deriveFileGitStatus({ path: 'a', changeType: 'modified', state: 'unstaged' })).toBe('modified');
    expect(deriveFileGitStatus({ path: 'a', changeType: 'modified', state: 'staged' })).toBe('modified');
  });
});

describe('buildTreeStatus (pure helper)', () => {
  test('normalizes a worker (no leading slash) path to match a leading-slash FileNode path', () => {
    const nodes = [buildFileNode('/docs/intro.adoc', FILE_NODE_ID)];
    const result = buildTreeStatus([{ path: 'docs/intro.adoc', changeType: 'modified', state: 'unstaged' }], nodes);
    expect(result.statusByFileNodeId).toEqual({ [FILE_NODE_ID]: 'modified' });
  });

  test('skips a change with no matching FileNode (e.g. an internal or not-yet-imported path)', () => {
    const nodes = [buildFileNode('/docs/intro.adoc', FILE_NODE_ID)];
    const result = buildTreeStatus(
      [{ path: '.collab/some-blob', changeType: 'added', state: 'untracked' }],
      nodes,
    );
    expect(result.statusByFileNodeId).toEqual({});
  });

  test('applies deriveFileGitStatus precedence per matched change', () => {
    const otherId = '550e8400-e29b-41d4-a716-446655440012';
    const nodes = [buildFileNode('/a.adoc', FILE_NODE_ID), buildFileNode('/b.adoc', otherId)];
    const result = buildTreeStatus(
      [
        { path: 'a.adoc', changeType: 'modified', state: 'conflicted' },
        { path: 'b.adoc', changeType: 'added', state: 'untracked' },
      ],
      nodes,
    );
    expect(result.statusByFileNodeId).toEqual({ [FILE_NODE_ID]: 'conflicted', [otherId]: 'untracked' });
  });
});

describe('buildTreeStatus with ignored paths', () => {
  const IDS = [1, 2, 3, 4].map((index) => `550e8400-e29b-41d4-a716-44665544002${index}`);

  test('marks an ignored file, and an ignored folder with everything in it', () => {
    const nodes = ['/drafts', '/drafts/old/ideas.adoc', '/out.pdf', '/drafts-2025.adoc'].map((path, index) =>
      buildFileNode(path, IDS[index]),
    );
    const result = buildTreeStatus([], nodes, ['drafts/', 'out.pdf']);
    expect(result.statusByFileNodeId).toEqual({ [IDS[0]]: 'ignored', [IDS[1]]: 'ignored', [IDS[2]]: 'ignored' });
  });

  test('a change to a file git tracks wins over an ignore rule that matches its folder', () => {
    const result = buildTreeStatus(
      [{ path: 'drafts/kept.adoc', changeType: 'modified', state: 'unstaged' }],
      [buildFileNode('/drafts/kept.adoc', IDS[0])],
      ['drafts/'],
    );
    expect(result.statusByFileNodeId).toEqual({ [IDS[0]]: 'modified' });
  });
});

const oneSettledOneOpen: GitWorkerClient['listConflicts'] = async () => ({
  ok: true,
  data: {
    operationId: '550e8400-e29b-41d4-a716-446655440030',
    operationKind: 'PULL',
    targetBranch: null,
    files: [
      { path: 'guide.adoc', isBinary: false, resolved: false },
      { path: 'intro.adoc', isBinary: false, resolved: true },
    ],
  },
});
const alreadySettled: GitWorkerClient['listConflicts'] = async () => ({ ok: false, error: 'NoConflictInProgressError' });
const workerGone: GitWorkerClient['listConflicts'] = async () => {
  throw new GitWorkerTransportError('connection refused');
};

/** Builds a `getStatus` fake resolving with a fixed result. */
function mockGetStatus(result: GitWorkerResult<GitWorkerStatusData>) {
  return jest.fn(async () => result);
}

function buildServer(options: {
  role?: string | null;
  client?: Partial<GitWorkerClient>;
  nodes?: FileNode[];
}): FastifyInstance {
  const { role = 'viewer', client = {}, nodes = [] } = options;
  const instance = Fastify();
  instance.setErrorHandler(errorHandler);
  instance.decorate('repos', {
    projectMember: {
      findByCompositeKey: jest.fn(async () => (role === null ? null : { role: { value: role } })),
    },
    auditLog: { save: jest.fn() },
    fileNode: { findByProjectId: jest.fn(async () => nodes) },
  } as never);
  instance.decorate('stores', {
    gitWorkerClient: {
      getStatus: mockGetStatus({ ok: true, data: statusData([]) }),
      ...client,
    },
  } as never);
  return instance;
}

async function register(instance: FastifyInstance) {
  await instance.register(gitTreeStatusRoutes);
  return instance;
}

function getTreeStatus(app: FastifyInstance, projectId: string) {
  return app.inject({ method: 'GET', url: `/api/projects/${projectId}/git/tree-status` });
}

describe('GET /projects/:projectId/git/tree-status', () => {
  test('returns 200 with the FileNodeId -> FileGitStatus map', async () => {
    const nodes = [buildFileNode('/docs/intro.adoc', FILE_NODE_ID)];
    const getStatus = mockGetStatus({
      ok: true,
      data: statusData([{ path: 'docs/intro.adoc', changeType: 'modified', state: 'staged' }]),
    });
    const instance = await register(buildServer({ role: 'viewer', nodes, client: { getStatus } }));

    const response = await getTreeStatus(instance, PROJECT_ID);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ statusByFileNodeId: { [FILE_NODE_ID]: 'modified' } });
    // Without this the worker leaves the ignored files out, and the tree could not grey them.
    expect(getStatus).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID, includeIgnored: true });

    await instance.close();
  });

  describe('while a pull waits on conflicts, which the working tree shows no trace of', () => {
    const SETTLED_ID = '550e8400-e29b-41d4-a716-446655440012';
    const nodes = [buildFileNode('/guide.adoc', FILE_NODE_ID), buildFileNode('/intro.adoc', SETTLED_ID)];
    const getStatus = mockGetStatus({ ok: true, data: { ...statusData([]), syncStatus: 'CONFLICTED' } });

    test('marks the files still to decide, and not the settled ones', async () => {
      const instance = await register(buildServer({ nodes, client: { getStatus, listConflicts: oneSettledOneOpen } }));

      const response = await getTreeStatus(instance, PROJECT_ID);

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ statusByFileNodeId: { [FILE_NODE_ID]: 'conflicted' } });

      await instance.close();
    });

    test('still answers when the conflict was settled between the two worker calls', async () => {
      const instance = await register(buildServer({ nodes, client: { getStatus, listConflicts: alreadySettled } }));

      const response = await getTreeStatus(instance, PROJECT_ID);

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ statusByFileNodeId: {} });

      await instance.close();
    });

    test('reports the worker unavailable when it goes away before the conflict list', async () => {
      const instance = await register(buildServer({ nodes, client: { getStatus, listConflicts: workerGone } }));

      const response = await getTreeStatus(instance, PROJECT_ID);

      expect(response.statusCode).toBe(502);

      await instance.close();
    });
  });

  test('gates BEFORE calling the worker: a non-member gets 403', async () => {
    const getStatusMock = mockGetStatus({ ok: true, data: statusData([]) });
    const instance = await register(buildServer({ role: null, client: { getStatus: getStatusMock } }));

    const response = await getTreeStatus(instance, PROJECT_ID);

    expect(response.statusCode).toBe(403);
    expect(getStatusMock).not.toHaveBeenCalled();

    await instance.close();
  });

  test('maps a domain refusal through the error helper — RepositoryNotConnectedError -> 404', async () => {
    const instance = await register(
      buildServer({
        role: 'viewer',
        client: { getStatus: mockGetStatus({ ok: false, error: 'RepositoryNotConnectedError' }) },
      }),
    );

    const response = await getTreeStatus(instance, PROJECT_ID);

    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('repository_not_connected');

    await instance.close();
  });

  test('maps a thrown transport failure to 502 without leaking transport internals', async () => {
    const instance = await register(
      buildServer({
        role: 'viewer',
        client: {
          getStatus: jest.fn(async () => {
            throw new GitWorkerTransportError('git-worker request to /internal/git/status failed: secret-squirrel');
          }),
        },
      }),
    );

    const response = await getTreeStatus(instance, PROJECT_ID);

    expect(response.statusCode).toBe(502);
    expect(response.json().error.code).toBe('git_worker_unavailable');
    expect(JSON.stringify(response.json())).not.toContain('secret-squirrel');

    await instance.close();
  });

  test('propagates a non-transport worker failure instead of reporting the worker unavailable', async () => {
    const instance = await register(
      buildServer({
        role: 'viewer',
        client: {
          getStatus: jest.fn(async () => {
            throw new Error('unexpected failure');
          }),
        },
      }),
    );

    const response = await getTreeStatus(instance, PROJECT_ID);

    expect(response.statusCode).toBe(500);
    expect(response.json().error.code).toBe('INTERNAL_ERROR');

    await instance.close();
  });
});
