import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { ProjectRepository, UserRepository } from '@asciidocollab/domain';
import { PrismaGitWorkerPresence } from '../../../src/persistence/git/prisma-git-worker-presence';
import { PrismaGitOperationRepository } from '../../../src/persistence/git/prisma-git-operation.repository';
import { PrismaUserRepository } from '../../../src/persistence/user/prisma-user.repository';
import { PrismaProjectRepository } from '../../../src/persistence/project/prisma-project.repository';
import { startTestContainer, stopTestContainer, TestContainer } from '../../helpers/prisma-test-container';
import { createTestProject, createTestUser } from '../../helpers/test-data';

const WORKER = 'worker-a';
const ALIVE_WINDOW_MS = 60_000;

describe('PrismaGitWorkerPresence', () => {
  let container: TestContainer;
  let client: PrismaClient;
  let presence: PrismaGitWorkerPresence;
  let userRepo: UserRepository;
  let projectRepo: ProjectRepository;

  beforeAll(async () => {
    container = await startTestContainer();
    client = container.client;
    presence = new PrismaGitWorkerPresence(client);
    userRepo = new PrismaUserRepository(client);
    projectRepo = new PrismaProjectRepository(client);
  });

  afterAll(async () => {
    await stopTestContainer(container);
  });

  beforeEach(async () => {
    await client.gitWorker.deleteMany();
    await client.gitProjectLock.deleteMany();
    await client.gitOperation.deleteMany();
    await client.project.deleteMany();
    await client.user.deleteMany();
  });

  /** A RUNNING pull on a project of its own, claimed by `worker`, whose heartbeat is `ageMs` old. */
  async function runningPull(worker: PrismaGitOperationRepository, ageMs = 10 * 60_000) {
    const owner = createTestUser();
    await userRepo.save(owner);
    const project = createTestProject();
    await projectRepo.save(project);
    const pull = await worker.enqueue({ projectId: project.id, kind: 'PULL', triggeredByUserId: owner.id });
    const claimed = await worker.claimNextQueued(30_000);
    await client.gitOperation.update({ where: { id: pull.id.value }, data: { heartbeatAt: new Date(Date.now() - ageMs) } });
    if (claimed === null) throw new Error('expected the pull to be claimed');
    return claimed;
  }

  describe('taking an identity', () => {
    it('takes one nobody holds, and refuses a second process that also saw nobody', async () => {
      const first = randomUUID();

      expect(await presence.take(WORKER, first, null)).toBe(true);
      expect(await presence.take(WORKER, randomUUID(), null)).toBe(false);
      expect(await presence.read(WORKER)).toHaveProperty('instanceId', first);
    });

    it('takes one over from the process it saw, but not once that process renewed it since', async () => {
      const crashed = randomUUID();
      await presence.take(WORKER, crashed, null);
      const seen = await presence.read(WORKER);
      if (seen === null) throw new Error('expected the identity to be held');
      await new Promise((resolve) => setTimeout(resolve, 5));
      await presence.beat(WORKER, crashed);

      expect(await presence.take(WORKER, randomUUID(), seen)).toBe(false);
      const renewed = await presence.read(WORKER);
      const successor = randomUUID();
      expect(await presence.take(WORKER, successor, renewed)).toBe(true);
      expect(await presence.read(WORKER)).toHaveProperty('instanceId', successor);
    });

    it('tells the process it was taken from, which can no longer renew or give it up', async () => {
      const old = randomUUID();
      await presence.take(WORKER, old, null);
      const successor = randomUUID();
      await presence.take(WORKER, successor, await presence.read(WORKER));

      expect(await presence.beat(WORKER, old)).toBe(false);
      await presence.leave(WORKER, old);
      expect(await presence.read(WORKER)).toHaveProperty('instanceId', successor);
      expect(await presence.beat(WORKER, successor)).toBe(true);
    });

    it('gives it up on leaving, so the next process takes it at once', async () => {
      const instance = randomUUID();
      await presence.take(WORKER, instance, null);

      await presence.leave(WORKER, instance);

      expect(await presence.read(WORKER)).toBeNull();
      expect(await presence.take(WORKER, randomUUID(), null)).toBe(true);
    });
  });

  describe('releasing an identity that will not come back', () => {
    it('lists what it holds: its process and only its own running operations', async () => {
      const workerA = new PrismaGitOperationRepository(client, { workerId: WORKER });
      const workerB = new PrismaGitOperationRepository(client, { workerId: 'worker-b' });
      const mine = await runningPull(workerA);
      await runningPull(workerB);
      await presence.take(WORKER, randomUUID(), null);

      const holdings = await presence.holdings(WORKER);

      expect(holdings.presence).not.toBeNull();
      expect(holdings.operations.map(({ id, kind }) => ({ id, kind }))).toEqual([{ id: mine.id.value, kind: 'PULL' }]);
    });

    it('lists the project guard leases it holds, and gives them up on release so another worker takes the project', async () => {
      const owner = createTestUser();
      await userRepo.save(owner);
      const project = createTestProject();
      await projectRepo.save(project);
      const expiresAt = new Date(Date.now() - 10 * 60_000);
      await client.gitProjectLock.create({
        data: { projectId: project.id.value, holderId: randomUUID(), workerId: WORKER, expiresAt },
      });
      const workerB = new PrismaGitOperationRepository(client, { workerId: 'worker-b' });
      const beforeRelease = await workerB.withGuard(project.id, async () => 'before release', { purpose: 'COMMIT' });
      const holdings = await presence.holdings(WORKER);
      const outcome = await presence.release(WORKER, new Date(Date.now() - ALIVE_WINDOW_MS));

      expect(beforeRelease.success).toBe(false);
      expect(holdings.projectLeases).toEqual([{ projectId: project.id.value, expiresAt }]);
      expect(outcome).toEqual({ released: true, operationIds: [], leaseProjectIds: [project.id.value] });
      expect(await workerB.withGuard(project.id, async () => 'after release', { purpose: 'COMMIT' })).toEqual({
        success: true,
        value: 'after release',
      });
    });

    it('keeps its project guard leases while its process still renews it', async () => {
      const project = createTestProject();
      await projectRepo.save(project);
      await client.gitProjectLock.create({
        data: { projectId: project.id.value, holderId: randomUUID(), workerId: WORKER, expiresAt: new Date(Date.now() - 1000) },
      });
      await presence.take(WORKER, randomUUID(), null);

      const outcome = await presence.release(WORKER, new Date(Date.now() - ALIVE_WINDOW_MS));

      expect(outcome.released).toBe(false);
      expect(await client.gitProjectLock.findUnique({ where: { projectId: project.id.value } })).toMatchObject({
        workerId: WORKER,
      });
    });

    it('refuses while its process still renews it, changing nothing', async () => {
      const workerA = new PrismaGitOperationRepository(client, { workerId: WORKER });
      const held = await runningPull(workerA);
      const instance = randomUUID();
      await presence.take(WORKER, instance, null);

      const outcome = await presence.release(WORKER, new Date(Date.now() - ALIVE_WINDOW_MS));

      expect(outcome.released).toBe(false);
      expect(await presence.beat(WORKER, instance)).toBe(true);
      expect(await client.gitOperation.findUniqueOrThrow({ where: { id: held.id.value } })).toMatchObject({
        workerId: WORKER,
        claimId: held.claimId,
      });
    });

    it('hands its operations to the next worker that looks, and stops its process should it resume all the same', async () => {
      const workerA = new PrismaGitOperationRepository(client, { workerId: WORKER });
      const workerB = new PrismaGitOperationRepository(client, { workerId: 'worker-b' });
      const held = await runningPull(workerA);
      const stopped = randomUUID();
      await presence.take(WORKER, stopped, null);
      await client.gitWorker.update({ where: { id: WORKER }, data: { heartbeatAt: new Date(Date.now() - 10 * 60_000) } });
      expect(await workerB.claimNextQueued(30_000)).toBeNull();

      const outcome = await presence.release(WORKER, new Date(Date.now() - ALIVE_WINDOW_MS));

      expect(outcome).toEqual({ released: true, operationIds: [held.id.value], leaseProjectIds: [] });
      expect(await presence.read(WORKER)).toBeNull();
      expect(await presence.beat(WORKER, stopped)).toBe(false);
      expect(await workerA.heartbeat(held.id, held.claimId ?? undefined)).toBe(false);
      const resumed = await workerB.claimNextQueued(30_000);
      expect(resumed?.id.value).toBe(held.id.value);
      expect(await client.gitOperation.findUniqueOrThrow({ where: { id: held.id.value } })).toMatchObject({
        workerId: 'worker-b',
      });
    });

    it('releases the operations of an identity whose process left no record', async () => {
      const workerA = new PrismaGitOperationRepository(client, { workerId: WORKER });
      const held = await runningPull(workerA);

      expect(await presence.release(WORKER, new Date(Date.now() - ALIVE_WINDOW_MS))).toEqual({
        released: true,
        operationIds: [held.id.value],
        leaseProjectIds: [],
      });
    });

    it('leaves operations that are not running alone', async () => {
      const workerA = new PrismaGitOperationRepository(client, { workerId: WORKER });
      const held = await runningPull(workerA);
      await workerA.transition(held.id, 'AWAITING_CONFLICT');

      expect(await presence.release(WORKER, new Date(Date.now() - ALIVE_WINDOW_MS))).toEqual({
        released: true,
        operationIds: [],
        leaseProjectIds: [],
      });
      expect(await client.gitOperation.findUniqueOrThrow({ where: { id: held.id.value } })).toMatchObject({
        state: 'AWAITING_CONFLICT',
      });
    });
  });
});
