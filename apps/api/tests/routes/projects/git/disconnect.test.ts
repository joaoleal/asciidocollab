import { randomUUID } from 'crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { GitRepository, GitRepositoryId, ProjectId } from '@asciidocollab/domain';
import { gitDisconnectRoutes } from '../../../../src/routes/projects/git/disconnect';
import { errorHandler } from '../../../../src/plugins/error-handler';
import { decorateApp } from '../../../helpers/decorate-app';

jest.mock('../../../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _reply: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => ACTOR_ID),
}));

const ACTOR_ID = '550e8400-e29b-41d4-a716-446655440001';
const PROJECT_ID = '550e8400-e29b-41d4-a716-446655440002';

function existingRepository(): GitRepository {
  return new GitRepository(
    GitRepositoryId.create(randomUUID()),
    ProjectId.create(PROJECT_ID),
    { value: 'github', equals: () => false } as never,
    'https://github.com/acme/existing.git',
    PROJECT_ID,
    'main',
    'UP_TO_DATE' as never,
  );
}

interface HarnessOptions {
  /** The caller's role on `PROJECT_ID`, or null for "not a member". */
  role?: string | null;
  /** A pre-existing `GitRepository` row `findByProjectId` should resolve, or null for none. */
  existing?: GitRepository | null;
  /** Whether the project has an active git operation (single-flight guard trips). */
  activeOperation?: boolean;
  /** When true, `services.gitCredentialStore` is left undefined (store not configured). */
  credentialStoreMissing?: boolean;
  /** When true, the git-worker cannot be reached to remove the provider webhook. */
  workerUnreachable?: boolean;
}

function buildHarness(options: HarnessOptions = {}) {
  const {
    role = 'owner',
    existing = existingRepository(),
    activeOperation = false,
    credentialStoreMissing = false,
    workerUnreachable = false,
  } = options;

  const deletedGitRepositoryIds: string[] = [];
  const deletedCredentialProjectIds: string[] = [];
  const auditSave = jest.fn();
  const afterDisconnect = jest.fn(async () => {
    // The fallback reads the project as having no repository, so the link must already be gone.
    if (deletedGitRepositoryIds.length === 0) throw new Error('the repository link still exists');
    return true;
  });

  const gitRepositoryDelete = jest.fn(async (id: { value: string }) => {
    deletedGitRepositoryIds.push(id.value);
  });
  const credentialDelete = jest.fn(async (projectId: { value: string }) => {
    deletedCredentialProjectIds.push(projectId.value);
  });
  const findByProjectId = jest.fn(async () => existing);
  const deregisterWebhook = jest.fn(async () => {
    if (workerUnreachable) throw new Error('connect ECONNREFUSED 127.0.0.1:4010');
    return { ok: true, data: { deregistered: true } };
  });

  const build = async (): Promise<FastifyInstance> => {
    const app = Fastify();
    app.setErrorHandler(errorHandler);
    await app.register(rateLimit, { global: false });
    app.decorate('config', { git: { rateLimitMax: 20, rateLimitWindow: 60_000 } } as never);
    app.decorate('repos', {
      projectMember: {
        findByCompositeKey: jest.fn(async () => (role === null ? null : { role: { value: role } })),
      },
      auditLog: { save: auditSave },
      gitRepository: { findByProjectId, delete: gitRepositoryDelete },
      gitOperation: {
        withGuard: jest.fn(async (_projectId: unknown, action: () => Promise<unknown>) => {
          if (activeOperation) {
            return { success: false, error: { name: 'GitOperationInProgressError' } };
          }
          const value = await action();
          return { success: true, value };
        }),
      },
    } as never);
    app.decorate('services', {
      gitCredentialStore: credentialStoreMissing
        ? undefined
        : { save: jest.fn(), load: jest.fn(async () => null), delete: credentialDelete },
    } as never);
    decorateApp(app, 'stores', { gitWorkerClient: { deregisterWebhook } });
    decorateApp(app, 'agent', { policyGitFallback: { afterDisconnect } });
    await app.register(gitDisconnectRoutes);
    await app.ready();
    return app;
  };

  return {
    build,
    findByProjectId,
    gitRepositoryDelete,
    credentialDelete,
    deletedGitRepositoryIds,
    deletedCredentialProjectIds,
    deregisterWebhook,
    afterDisconnect,
  };
}

function disconnect(app: FastifyInstance, projectId: string) {
  return app.inject({ method: 'POST', url: `/api/projects/${projectId}/git/disconnect`, payload: {} });
}

describe('POST /projects/:projectId/git/disconnect', () => {
  it('answers 200 {ok:true} and deletes both the repository row and the stored credential', async () => {
    const repository = existingRepository();
    const { build, deletedGitRepositoryIds, deletedCredentialProjectIds } = buildHarness({ existing: repository });
    const app = await build();

    const response = await disconnect(app, PROJECT_ID);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true });
    expect(deletedGitRepositoryIds).toEqual([repository.id.value]);
    expect(deletedCredentialProjectIds).toEqual([PROJECT_ID]);

    await app.close();
  });

  it('turns the agent policy back to review once the repository link is gone', async () => {
    const { build, afterDisconnect } = buildHarness();
    const app = await build();

    const response = await disconnect(app, PROJECT_ID);

    expect(response.statusCode).toBe(200);
    expect(afterDisconnect).toHaveBeenCalledTimes(1);
    expect(afterDisconnect).toHaveBeenCalledWith(expect.objectContaining({ value: PROJECT_ID }));
    await app.close();
  });

  it('leaves the agent policy alone when the disconnect is refused', async () => {
    const { build, afterDisconnect } = buildHarness({ role: 'editor' });
    const app = await build();

    const response = await disconnect(app, PROJECT_ID);

    expect(response.statusCode).toBe(403);
    expect(afterDisconnect).not.toHaveBeenCalled();
    await app.close();
  });

  it('asks the git-worker to remove the provider webhook before the credential is deleted', async () => {
    const { build, deregisterWebhook, credentialDelete } = buildHarness();
    const app = await build();

    await disconnect(app, PROJECT_ID);

    expect(deregisterWebhook).toHaveBeenCalledWith({ projectId: PROJECT_ID });
    // The worker needs the credential to call the provider, so it must still exist when asked.
    expect(deregisterWebhook.mock.invocationCallOrder[0]).toBeLessThan(credentialDelete.mock.invocationCallOrder[0] ?? 0);

    await app.close();
  });

  it('still disconnects when the git-worker cannot be reached to remove the webhook', async () => {
    const { build, deletedGitRepositoryIds, deletedCredentialProjectIds } = buildHarness({ workerUnreachable: true });
    const app = await build();

    const response = await disconnect(app, PROJECT_ID);

    expect(response.statusCode).toBe(200);
    expect(deletedGitRepositoryIds).toHaveLength(1);
    expect(deletedCredentialProjectIds).toEqual([PROJECT_ID]);

    await app.close();
  });

  it('answers 500 internal_error when the credential store is not configured', async () => {
    const { build, gitRepositoryDelete, credentialDelete } = buildHarness({ credentialStoreMissing: true });
    const app = await build();

    const response = await disconnect(app, PROJECT_ID);

    expect(response.statusCode).toBe(500);
    expect(response.json().error.code).toBe('internal_error');
    expect(gitRepositoryDelete).not.toHaveBeenCalled();
    expect(credentialDelete).not.toHaveBeenCalled();

    await app.close();
  });

  it('answers 403 for a non-owner and deletes nothing', async () => {
    const { build, gitRepositoryDelete, credentialDelete } = buildHarness({ role: 'editor' });
    const app = await build();

    const response = await disconnect(app, PROJECT_ID);

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('insufficient_role');
    expect(gitRepositoryDelete).not.toHaveBeenCalled();
    expect(credentialDelete).not.toHaveBeenCalled();

    await app.close();
  });

  it('answers 403 for a non-member and deletes nothing', async () => {
    const { build, gitRepositoryDelete } = buildHarness({ role: null });
    const app = await build();

    const response = await disconnect(app, PROJECT_ID);

    expect(response.statusCode).toBe(403);
    expect(gitRepositoryDelete).not.toHaveBeenCalled();

    await app.close();
  });

  it('answers 404 repository_not_connected when the project has no repository row', async () => {
    const { build, gitRepositoryDelete, credentialDelete } = buildHarness({ existing: null });
    const app = await build();

    const response = await disconnect(app, PROJECT_ID);

    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('repository_not_connected');
    expect(gitRepositoryDelete).not.toHaveBeenCalled();
    expect(credentialDelete).not.toHaveBeenCalled();

    await app.close();
  });

  it('answers 409 git_operation_in_progress when another git action is already in flight', async () => {
    const { build, gitRepositoryDelete } = buildHarness({ activeOperation: true });
    const app = await build();

    const response = await disconnect(app, PROJECT_ID);

    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('git_operation_in_progress');
    expect(gitRepositoryDelete).not.toHaveBeenCalled();

    await app.close();
  });

  it('answers 429 once the caller has spent the git rate limit', async () => {
    const repository = existingRepository();
    const app = Fastify();
    app.setErrorHandler(errorHandler);
    await app.register(rateLimit, { global: false });
    app.decorate('config', { git: { rateLimitMax: 1, rateLimitWindow: 60_000 } } as never);
    app.decorate('repos', {
      projectMember: { findByCompositeKey: jest.fn(async () => ({ role: { value: 'owner' } })) },
      auditLog: { save: jest.fn() },
      gitRepository: { findByProjectId: jest.fn(async () => repository), delete: jest.fn() },
      gitOperation: {
        withGuard: jest.fn(async (_projectId: unknown, action: () => Promise<unknown>) => {
          const value = await action();
          return { success: true, value };
        }),
      },
    } as never);
    app.decorate('services', {
      gitCredentialStore: { save: jest.fn(), load: jest.fn(async () => null), delete: jest.fn() },
    } as never);
    decorateApp(app, 'stores', {
      gitWorkerClient: { deregisterWebhook: jest.fn(async () => ({ ok: true, data: { deregistered: true } })) },
    });
    decorateApp(app, 'agent', { policyGitFallback: { afterDisconnect: jest.fn(async () => false) } });
    await app.register(gitDisconnectRoutes);
    await app.ready();

    const first = await disconnect(app, PROJECT_ID);
    const second = await disconnect(app, PROJECT_ID);

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(429);

    await app.close();
  });
});
