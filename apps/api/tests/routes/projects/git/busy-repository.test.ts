import { randomUUID } from 'crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { ProjectId } from '@asciidocollab/domain';
import {
  BackgroundFetchYieldingGitOperationRepository,
  PrismaGitOperationRepository,
  PrismaGitRepositoryRepository,
  PrismaGitWorkerPresence,
} from '@asciidocollab/infrastructure';
import { startTestContainer, stopTestContainer, type TestContainer } from '@asciidocollab/testing';
import { gitPullRoutes } from '../../../../src/routes/projects/git/pull';
import { gitDisconnectRoutes } from '../../../../src/routes/projects/git/disconnect';
import { errorHandler } from '../../../../src/plugins/error-handler';
import { decorateApp } from '../../../helpers/decorate-app';

jest.mock('../../../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _reply: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => ACTOR_ID),
}));

const ACTOR_ID = '550e8400-e29b-41d4-a716-446655440001';

/**
 * A busy project answers 409 against the real single-flight guard, not a mock of it: the routes run
 * over the same decorated `PrismaGitOperationRepository` the composition root wires, on a real
 * Postgres, while a second repository instance — standing in for the git worker, a separate process
 * — holds the project's guard for a synchronous action such as a commit.
 */
describe('a git route on a project whose guard another process holds', () => {
  let testContext: TestContainer;
  let app: FastifyInstance;
  let worker: PrismaGitOperationRepository;

  beforeAll(async () => {
    testContext = await startTestContainer();
    const { client } = testContext;
    worker = new PrismaGitOperationRepository(client);

    app = Fastify();
    app.setErrorHandler(errorHandler);
    await app.register(rateLimit, { global: false });
    app.decorate('gitOperationWatcher', { watch: jest.fn(), watchActive: jest.fn(), watchConnect: jest.fn() });
    app.decorate('config', { git: { rateLimitMax: 100, rateLimitWindow: 60_000 } } as never);
    app.decorate('repos', {
      projectMember: { findByCompositeKey: jest.fn(async () => ({ role: { value: 'owner' } })) },
      auditLog: { save: jest.fn() },
      collaborationSession: { findActiveDocumentIds: jest.fn(async () => []) },
      gitRepository: new PrismaGitRepositoryRepository(client),
      // As apps/api/src/di/repositories.ts wires it, with a short wait so a refusal is quick.
      gitOperation: new BackgroundFetchYieldingGitOperationRepository(new PrismaGitOperationRepository(client), {
        maxWaitMs: 200,
      }),
    } as never);
    app.decorate('services', {
      gitCredentialStore: { save: jest.fn(), load: jest.fn(async () => null), delete: jest.fn() },
    } as never);
    // A disconnect asks the git worker to remove the provider webhook; no worker runs here.
    decorateApp(app, 'stores', {
      gitWorkerClient: { deregisterWebhook: jest.fn(async () => ({ ok: true, data: { deregistered: false } })) },
    });
    // A disconnect turns the project's review-free agent choices back to review; no policy is stored here.
    decorateApp(app, 'agent', { policyGitFallback: { afterDisconnect: jest.fn(async () => false) } });
    await app.register(gitPullRoutes);
    await app.register(gitDisconnectRoutes);
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await stopTestContainer(testContext);
  });

  async function connectedProject(): Promise<ProjectId> {
    const projectId = randomUUID();
    await testContext.client.project.create({ data: { id: projectId, name: 'Busy project' } });
    await testContext.client.gitRepository.create({
      data: {
        projectId,
        provider: 'GITHUB',
        remoteUrl: 'https://github.com/acme/busy.git',
        credentialRef: projectId,
      },
    });
    return ProjectId.create(projectId);
  }

  /** Holds `projectId`'s guard from the "worker" until the returned `release` is called. */
  async function holdGuard(projectId: ProjectId) {
    const { promise: entered, resolve: markEntered } = Promise.withResolvers<void>();
    const { promise: released, resolve: release } = Promise.withResolvers<void>();
    const guarded = worker.withGuard(projectId, async () => {
      markEntered();
      await released;
      return 'committed';
    }, { purpose: 'COMMIT' });
    await entered;
    return { release, guarded };
  }

  it('answers 409 git_operation_in_progress to a pull, and 202 once the guarded action is done', async () => {
    const projectId = await connectedProject();
    const held = await holdGuard(projectId);

    const refused = await app.inject({ method: 'POST', url: `/api/projects/${projectId.value}/git/pull`, payload: {} });
    held.release();
    expect(await held.guarded).toEqual({ success: true, value: 'committed' });
    const accepted = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId.value}/git/pull`,
      payload: {},
    });

    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: { code: 'git_operation_in_progress' } });
    expect(accepted.statusCode).toBe(202);
  });

  it('answers 409 git_operation_in_progress to a disconnect and leaves the repository link in place', async () => {
    const projectId = await connectedProject();
    const held = await holdGuard(projectId);

    const refused = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId.value}/git/disconnect`,
      payload: {},
    });
    held.release();
    await held.guarded;

    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: { code: 'git_operation_in_progress' } });
    expect(await testContext.client.gitRepository.findUnique({ where: { projectId: projectId.value } })).not.toBeNull();
  });

  it('answers 409 for as long as a git worker that stopped answering holds the project, however long ago its lease ran out, and serves the request once an operator released that worker', async () => {
    const projectId = await connectedProject();
    // A worker suspended mid-action: its lease ran out long ago, but it may still resume and write.
    await testContext.client.gitProjectLock.create({
      data: {
        projectId: projectId.value,
        holderId: randomUUID(),
        workerId: 'git-worker-b',
        expiresAt: new Date(Date.now() - 10 * 60_000),
      },
    });

    const pull = () => app.inject({ method: 'POST', url: `/api/projects/${projectId.value}/git/pull`, payload: {} });
    const disconnect = () =>
      app.inject({ method: 'POST', url: `/api/projects/${projectId.value}/git/disconnect`, payload: {} });
    const refusedPull = await pull();
    const refusedDisconnect = await disconnect();
    const released = await new PrismaGitWorkerPresence(testContext.client).release(
      'git-worker-b',
      new Date(Date.now() - 60_000),
    );
    const acceptedPull = await pull();

    expect(refusedPull.statusCode).toBe(409);
    expect(refusedPull.json()).toMatchObject({ error: { code: 'git_operation_in_progress' } });
    expect(refusedDisconnect.statusCode).toBe(409);
    expect(refusedDisconnect.json()).toMatchObject({ error: { code: 'git_operation_in_progress' } });
    expect(released).toEqual({ released: true, operationIds: [], leaseProjectIds: [projectId.value] });
    expect(acceptedPull.statusCode).toBe(202);
  });

  it('answers 200 to a disconnect on a free project, whose guarded action deletes the repository link without waiting on its own guard', async () => {
    const projectId = await connectedProject();

    const response = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId.value}/git/disconnect`,
      payload: {},
    });

    expect(response.statusCode).toBe(200);
    expect(await testContext.client.gitRepository.findUnique({ where: { projectId: projectId.value } })).toBeNull();
  });
});
