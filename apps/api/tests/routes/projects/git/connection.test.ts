import Fastify, { type FastifyInstance } from 'fastify';
import { GitProvider, GitRepository, GitRepositoryId, ProjectId } from '@asciidocollab/domain';
import { gitConnectionRoutes, withoutUserInfo } from '../../../../src/routes/projects/git/connection';
import { errorHandler } from '../../../../src/plugins/error-handler';
import { decorateApp } from '../../../helpers/decorate-app';

jest.mock('../../../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _reply: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => ACTOR_ID),
}));

const ACTOR_ID = '550e8400-e29b-41d4-a716-446655440001';
const PROJECT_ID = '550e8400-e29b-41d4-a716-446655440002';
const CONNECTED_AT = new Date('2026-12-01T10:00:00.000Z');

function repository(remoteUrl = 'https://gitlab.example.com/team/handbook.git'): GitRepository {
  return new GitRepository(
    GitRepositoryId.create('550e8400-e29b-41d4-a716-446655440063'),
    ProjectId.create(PROJECT_ID),
    GitProvider.create('gitlab'),
    remoteUrl,
    PROJECT_ID,
    'main',
    'UP_TO_DATE',
    'main',
    null,
    null,
    CONNECTED_AT,
  );
}

interface ServerOptions {
  role?: string | null;
  project?: boolean;
  stored?: GitRepository | null;
}

async function buildServer(options: ServerOptions = {}): Promise<FastifyInstance> {
  const { role = 'viewer', project = true, stored = null } = options;
  const app = Fastify();
  app.setErrorHandler(errorHandler);
  decorateApp(app, 'repos', {
    project: { findById: jest.fn(async () => (project ? { id: ProjectId.create(PROJECT_ID) } : null)) },
    projectMember: {
      findByCompositeKey: jest.fn(async () => (role === null ? null : { role: { value: role } })),
    },
    auditLog: { save: jest.fn() },
    gitRepository: { findByProjectId: jest.fn(async () => stored) },
  });
  await app.register(gitConnectionRoutes);
  await app.ready();
  return app;
}

function getConnection(app: FastifyInstance) {
  return app.inject({ method: 'GET', url: `/api/projects/${PROJECT_ID}/git/connection` });
}

describe('GET /api/projects/:projectId/git/connection', () => {
  it('names the provider, remote and branch of a connected project', async () => {
    const app = await buildServer({ stored: repository() });

    const response = await getConnection(app);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      connected: true,
      provider: 'gitlab',
      remoteUrl: 'https://gitlab.example.com/team/handbook.git',
      currentBranch: 'main',
      defaultBranch: 'main',
      connectedAt: '2026-12-01T10:00:00.000Z',
    });
    await app.close();
  });

  it('answers a project that is not connected with 200, not a 404 a browser would log', async () => {
    const app = await buildServer({ stored: null });

    const response = await getConnection(app);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ connected: false });
    await app.close();
  });

  it('never echoes a user name or password stored in the remote URL', async () => {
    const app = await buildServer({ stored: repository('https://reader:s3cret@gitlab.example.com/team/handbook.git') });

    const response = await getConnection(app);

    expect(response.json()).toMatchObject({ remoteUrl: 'https://gitlab.example.com/team/handbook.git' });
    expect(response.body).not.toContain('s3cret');
    await app.close();
  });

  it('returns 403 to a caller who is not a project member', async () => {
    const app = await buildServer({ role: null, stored: repository() });

    const response = await getConnection(app);

    expect(response.statusCode).toBe(403);
    expect(response.body).not.toContain('gitlab.example.com');
    await app.close();
  });

  it('returns 404 for a project that does not exist', async () => {
    const app = await buildServer({ project: false });

    const response = await getConnection(app);

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: { code: 'PROJECT_NOT_FOUND' } });
    await app.close();
  });
});

describe('withoutUserInfo', () => {
  it.each([
    ['https://user:pass@host.example/a/b.git', 'https://host.example/a/b.git'],
    ['https://token@host.example/a/b.git', 'https://host.example/a/b.git'],
    ['https://host.example/a/b.git', 'https://host.example/a/b.git'],
    ['git@host.example:a/b.git', 'git@host.example:a/b.git'],
  ])('turns %s into %s', (stored, shown) => {
    expect(withoutUserInfo(stored)).toBe(shown);
  });
});
