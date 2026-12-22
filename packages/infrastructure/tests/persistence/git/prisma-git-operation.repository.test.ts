// Requires a live Postgres via testcontainers (see helpers/prisma-test-container.ts), which this
// sandbox cannot run (Prisma's `db push` refuses to execute under an AI agent without explicit
// user consent — verified against the sibling prisma-git-credential-store.test.ts, which fails the
// same way here). Authored and believed correct against the real `GitOperation`/`GitConflict`/
// `GitRepository` tables; exercise it in an environment with a real database (this is exactly the
// FIFO/SKIP-LOCKED-concurrency/stale-reclaim/withGuard-concurrency coverage this suite needs). The
// runnable equivalent — mapping + control-flow, against a fake Prisma client — lives in
// prisma-git-operation.repository.unit.test.ts.
import {
  DisconnectRepositoryUseCase,
  GitOperationRepository,
  GitOperationInProgressError,
  ProjectNotFoundError,
  GitProvider,
  Role,
  UserRepository,
  ProjectRepository,
  Project,
  ProjectId,
  User,
  UserId,
} from '@asciidocollab/domain';
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaGitOperationRepository } from '../../../src/persistence/git/prisma-git-operation.repository';
import { PrismaGitContentChangeMonitor } from '../../../src/persistence/git/prisma-git-content-change-monitor';
import { PrismaGitCredentialStore } from '../../../src/persistence/git/prisma-git-credential-store';
import { PrismaGitRepositoryRepository } from '../../../src/persistence/project/prisma-git-repository.repository';
import { PrismaProjectMemberRepository } from '../../../src/persistence/project/prisma-project-member.repository';
import { PrismaAuditLogRepository } from '../../../src/persistence/admin/prisma-audit-log.repository';
import { PrismaUserRepository } from '../../../src/persistence/user/prisma-user.repository';
import { PrismaProjectRepository } from '../../../src/persistence/project/prisma-project.repository';
import { SessionEncryption } from '../../../src/services/session-encryption';
import { startTestContainer, stopTestContainer, TestContainer } from '../../helpers/prisma-test-container';
import {
  createTestUser,
  createTestProject,
  createTestGitRepository,
  createTestProjectMember,
} from '../../helpers/test-data';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// 32 zero bytes in base64 — a fixed credential-encryption key for the disconnect round-trip.
const CREDENTIAL_KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

/**
 * A guarded action that parks until the test releases it, so the test can act while the guard is
 * provably held: `entered` resolves once the action is running, `release()` lets it finish.
 */
function holdOpen() {
  const { promise: entered, resolve: markEntered } = Promise.withResolvers<void>();
  const { promise: released, resolve: release } = Promise.withResolvers<void>();
  return { entered, markEntered, released, release };
}

/**
 * A guard on `projectId` whose action takes `holdMs`; `ran()` reports whether the action was let in.
 */
function guardHoldingFor(repo: GitOperationRepository, projectId: ProjectId, holdMs: number) {
  let ran = false;
  return {
    run: () =>
      repo.withGuard(projectId, async () => {
        ran = true;
        await wait(holdMs);
        return 'guarded';
      }, { purpose: 'COMMIT' }),
    ran: () => ran,
  };
}

/** Enqueues a PULL, resolving true when it was queued and false when the project was busy. */
function enqueueReportingRefusal(repo: GitOperationRepository, projectId: ProjectId, userId: UserId): Promise<boolean> {
  return repo.enqueue({ projectId, kind: 'PULL', triggeredByUserId: userId }).then(
    () => true,
    (error: unknown) => {
      if (error instanceof GitOperationInProgressError) return false;
      throw error;
    },
  );
}

/**
 * Leaves a lease row behind the way a process that died, or stopped answering, mid-action would have:
 * the API when `workerId` is null, otherwise the git worker running under that identity.
 */
async function leaveLeaseBehind(
  client: PrismaClient,
  projectId: string,
  expiresAt: Date,
  workerId: string | null = null,
): Promise<string> {
  const holderId = randomUUID();
  await client.gitProjectLock.create({ data: { projectId, holderId, expiresAt, workerId } });
  return holderId;
}

/** Whether the project's guard lets a guarded action and an enqueue in, in that order. */
async function guardAndEnqueueLetIn(
  repository: GitOperationRepository,
  projectId: ProjectId,
  userId: UserId,
): Promise<{ guarded: boolean; enqueued: boolean }> {
  const guard = await repository.withGuard(projectId, async () => 'ran', { purpose: 'COMMIT' });
  const enqueued = await enqueueReportingRefusal(repository, projectId, userId);
  return { guarded: guard.success, enqueued };
}

/** Leaves the operation's heartbeat older than any stale threshold the tests use, as a worker that stopped would. */
async function goStale(client: PrismaClient, operationId: string): Promise<void> {
  await client.gitOperation.update({ where: { id: operationId }, data: { heartbeatAt: new Date(Date.now() - 31_000) } });
}

describe('PrismaGitOperationRepository', () => {
  let container: TestContainer;
  let client: PrismaClient;
  let repo: PrismaGitOperationRepository;
  let gitRepositoryRepo: PrismaGitRepositoryRepository;
  let userRepo: UserRepository;
  let projectRepo: ProjectRepository;

  beforeAll(async () => {
    container = await startTestContainer();
    client = container.client;
    repo = new PrismaGitOperationRepository(client);
    gitRepositoryRepo = new PrismaGitRepositoryRepository(client);
    userRepo = new PrismaUserRepository(client);
    projectRepo = new PrismaProjectRepository(client);
  });

  afterAll(async () => {
    await stopTestContainer(container);
  });

  beforeEach(async () => {
    await client.gitConflict.deleteMany();
    await client.gitOperation.deleteMany();
    await client.gitRepository.deleteMany();
    await client.project.deleteMany();
    await client.user.deleteMany();
  });

  async function setupProjectAndUser(): Promise<{ project: Project; owner: User }> {
    const owner = createTestUser();
    await userRepo.save(owner);
    const project = createTestProject();
    await projectRepo.save(project);
    return { project, owner };
  }

  async function setupConnectedProject(): Promise<{ project: Project; owner: User }> {
    const { project, owner } = await setupProjectAndUser();
    await gitRepositoryRepo.save(createTestGitRepository(project.id, { currentBranch: 'main' }));
    return { project, owner };
  }

  /**
   * Enqueues an operation of `kind` for `project` and drives it straight to SUCCEEDED so the
   * project's single active slot is free for the next one — the partial-unique index rejects a
   * second active operation otherwise. A short wait between calls keeps `createdAt` strictly
   * ordered so "most recent" is deterministic.
   */
  async function seedSucceeded(project: Project, owner: User, kind: 'PULL' | 'BRANCH_SWITCH' | 'PUSH') {
    const enqueued = await repo.enqueue({ projectId: project.id, kind, triggeredByUserId: owner.id });
    await repo.claimNextQueued(30_000);
    await repo.transition(enqueued.id, 'SUCCEEDED');
    await wait(5);
    return enqueued;
  }

  describe('enqueue + claimNextQueued', () => {
    it('claims queued operations in first-in-first-out order', async () => {
      const { project: projectA, owner } = await setupProjectAndUser();
      const projectB = createTestProject();
      await projectRepo.save(projectB);

      const first = await repo.enqueue({ projectId: projectA.id, kind: 'COMMIT', triggeredByUserId: owner.id });
      const second = await repo.enqueue({ projectId: projectB.id, kind: 'PULL', triggeredByUserId: owner.id });

      const claimedFirst = await repo.claimNextQueued(30_000);
      const claimedSecond = await repo.claimNextQueued(30_000);

      expect(claimedFirst?.id.value).toBe(first.id.value);
      expect(claimedFirst?.state).toBe('RUNNING');
      expect(claimedFirst?.heartbeatAt).not.toBeNull();
      expect(claimedFirst?.startedAt).not.toBeNull();
      expect(claimedSecond?.id.value).toBe(second.id.value);
    });

    it('returns null when there is nothing to claim', async () => {
      expect(await repo.claimNextQueued(30_000)).toBeNull();
    });

    it('hands the worker the branch and the exact commits an approved push may send', async () => {
      const { project, owner } = await setupProjectAndUser();
      const commits = ['b'.repeat(40), 'a'.repeat(40)];

      const queued = await repo.enqueue({ projectId: project.id, kind: 'PUSH', triggeredByUserId: owner.id, branch: 'main', expectedCommits: commits });
      const claimed = await repo.claimNextQueued(30_000);

      expect(queued.expectedCommits).toEqual(commits);
      expect(claimed?.branch).toBe('main');
      expect(claimed?.expectedCommits).toEqual(commits);
    });

    it('holds a person’s own push to nothing in particular', async () => {
      const { project, owner } = await setupProjectAndUser();
      await repo.enqueue({ projectId: project.id, kind: 'PUSH', triggeredByUserId: owner.id, branch: null });
      const claimed = await repo.claimNextQueued(30_000);
      expect(claimed?.expectedCommits).toEqual([]);
    });

    it('reports a project deleted before the operation was queued as not found', async () => {
      const { owner } = await setupProjectAndUser();
      const gone = createTestProject();

      await expect(repo.enqueue({ projectId: gone.id, kind: 'FETCH', triggeredByUserId: owner.id })).rejects.toBeInstanceOf(
        ProjectNotFoundError,
      );
    });

    it('two concurrent claimers never receive the same queued operation (SKIP LOCKED)', async () => {
      const { owner } = await setupProjectAndUser();
      // One project per operation: the GitOperation_one_active_per_project partial-unique index caps a
      // project at a single active operation, so five simultaneously-queued ops must live on five
      // distinct projects. SKIP LOCKED concurrency is a property of the queue table, not of any one
      // project, so this exercises it exactly as well as five ops on one project would have.
      const projects = await Promise.all(
        Array.from({ length: 5 }, async () => {
          const project = createTestProject();
          await projectRepo.save(project);
          return project;
        }),
      );
      const enqueued = await Promise.all(
        projects.map((project, index) =>
          repo.enqueue({ projectId: project.id, kind: index % 2 === 0 ? 'PUSH' : 'PULL', triggeredByUserId: owner.id }),
        ),
      );

      const claimed = await Promise.all(Array.from({ length: 5 }, () => repo.claimNextQueued(30_000)));

      const claimedIds = claimed.map((op) => op?.id.value);
      expect(claimedIds.every((id) => id !== undefined)).toBe(true);
      // No two concurrent claimers ever grabbed the same row.
      expect(new Set(claimedIds).size).toBe(5);
      expect(new Set(claimedIds)).toEqual(new Set(enqueued.map((op) => op.id.value)));
      // A 6th claimer finds nothing left.
      expect(await repo.claimNextQueued(30_000)).toBeNull();
    });

    it('does not reclaim a RUNNING operation whose heartbeat is still fresh', async () => {
      const { project, owner } = await setupProjectAndUser();
      await repo.enqueue({ projectId: project.id, kind: 'PUSH', triggeredByUserId: owner.id });
      await repo.claimNextQueued(30_000); // now RUNNING with a fresh heartbeat

      expect(await repo.claimNextQueued(30_000)).toBeNull();
    });

    it('reclaims a RUNNING operation once its heartbeat has gone stale, preserving startedAt', async () => {
      const { project, owner } = await setupProjectAndUser();
      const enqueued = await repo.enqueue({ projectId: project.id, kind: 'PUSH', triggeredByUserId: owner.id });
      const firstClaim = await repo.claimNextQueued(30_000);

      // Simulate a crashed worker: back-date the heartbeat directly, since the test can't wait
      // out a real staleness window.
      await client.gitOperation.update({
        where: { id: enqueued.id.value },
        data: { heartbeatAt: new Date(Date.now() - 31_000) },
      });

      const reclaimed = await repo.claimNextQueued(30_000);

      expect(reclaimed?.id.value).toBe(enqueued.id.value);
      expect(reclaimed?.state).toBe('RUNNING');
      expect(reclaimed?.startedAt).toEqual(firstClaim?.startedAt);
      expect(reclaimed?.heartbeatAt).not.toBeNull();
      expect(reclaimed!.heartbeatAt!.getTime()).toBeGreaterThan(Date.now() - 5000);
    });

    it('prefers a QUEUED operation over reclaiming a stale RUNNING one', async () => {
      const { project: projectA, owner } = await setupProjectAndUser();
      const projectB = createTestProject();
      await projectRepo.save(projectB);

      const running = await repo.enqueue({ projectId: projectA.id, kind: 'PUSH', triggeredByUserId: owner.id });
      await repo.claimNextQueued(30_000);
      await client.gitOperation.update({
        where: { id: running.id.value },
        data: { heartbeatAt: new Date(Date.now() - 31_000) },
      });
      const queued = await repo.enqueue({ projectId: projectB.id, kind: 'PULL', triggeredByUserId: owner.id });

      const claimed = await repo.claimNextQueued(30_000);
      expect(claimed?.id.value).toBe(queued.id.value);

      // With the QUEUED one now claimed, the next call reclaims the stale RUNNING one.
      const reclaimed = await repo.claimNextQueued(30_000);
      expect(reclaimed?.id.value).toBe(running.id.value);
    });
  });

  describe('an operation whose worker stopped renewing it', () => {
    it('is not resumed by a worker with another identity, which may take only queued work', async () => {
      const workerA = new PrismaGitOperationRepository(client, { workerId: 'worker-a' });
      const workerB = new PrismaGitOperationRepository(client, { workerId: 'worker-b' });
      const { project, owner } = await setupProjectAndUser();
      const running = await workerA.enqueue({ projectId: project.id, kind: 'PULL', triggeredByUserId: owner.id });
      const claimed = await workerA.claimNextQueued(30_000);
      await goStale(client, running.id.value);
      const otherProject = createTestProject();
      await projectRepo.save(otherProject);
      const queued = await workerA.enqueue({ projectId: otherProject.id, kind: 'PUSH', triggeredByUserId: owner.id });

      expect(await workerB.claimNextQueued(30_000)).toHaveProperty('id.value', queued.id.value);
      expect(await workerB.claimNextQueued(30_000)).toBeNull();
      const untouched = await client.gitOperation.findUniqueOrThrow({ where: { id: running.id.value } });
      expect(untouched).toMatchObject({ state: 'RUNNING', workerId: 'worker-a', claimId: claimed?.claimId });
      expect(await workerA.heartbeat(running.id, claimed?.claimId ?? undefined)).toBe(true);
    });

    it('is resumed by the same identity, a restarted worker included, under a new claim', async () => {
      const workerA = new PrismaGitOperationRepository(client, { workerId: 'worker-a' });
      const { project, owner } = await setupProjectAndUser();
      const running = await workerA.enqueue({ projectId: project.id, kind: 'PULL', triggeredByUserId: owner.id });
      const claimed = await workerA.claimNextQueued(30_000);
      await goStale(client, running.id.value);

      const restarted = new PrismaGitOperationRepository(client, { workerId: 'worker-a' });
      const resumed = await restarted.claimNextQueued(30_000);

      expect(resumed?.id.value).toBe(running.id.value);
      expect(resumed?.claimId).not.toBe(claimed?.claimId);
      expect(await client.gitOperation.findUniqueOrThrow({ where: { id: running.id.value } })).toMatchObject({
        workerId: 'worker-a',
      });
    });

    it('is not resumed by a repository without an identity', async () => {
      const workerA = new PrismaGitOperationRepository(client, { workerId: 'worker-a' });
      const { project, owner } = await setupProjectAndUser();
      const running = await workerA.enqueue({ projectId: project.id, kind: 'PULL', triggeredByUserId: owner.id });
      await workerA.claimNextQueued(30_000);
      await goStale(client, running.id.value);

      expect(await repo.claimNextQueued(30_000)).toBeNull();
    });

    it('is resumed by any worker once nobody holds it any more', async () => {
      const workerA = new PrismaGitOperationRepository(client, { workerId: 'worker-a' });
      const workerB = new PrismaGitOperationRepository(client, { workerId: 'worker-b' });
      const { project, owner } = await setupProjectAndUser();
      const running = await workerA.enqueue({ projectId: project.id, kind: 'PULL', triggeredByUserId: owner.id });
      await workerA.claimNextQueued(30_000);
      await client.gitOperation.update({ where: { id: running.id.value }, data: { workerId: null, heartbeatAt: null } });

      expect(await workerB.claimNextQueued(30_000)).toHaveProperty('id.value', running.id.value);
      expect(await client.gitOperation.findUniqueOrThrow({ where: { id: running.id.value } })).toMatchObject({
        workerId: 'worker-b',
      });
    });

    it('belongs to the worker that began it', async () => {
      const workerA = new PrismaGitOperationRepository(client, { workerId: 'worker-a' });
      const workerB = new PrismaGitOperationRepository(client, { workerId: 'worker-b' });
      const { project, owner } = await setupProjectAndUser();
      const discard = await workerA.begin({ projectId: project.id, kind: 'DISCARD', triggeredByUserId: owner.id });
      await goStale(client, discard.id.value);

      expect(await workerB.claimNextQueued(30_000)).toBeNull();
      expect(await workerA.claimNextQueued(30_000)).toHaveProperty('id.value', discard.id.value);
    });

    it('belongs, once resumed after its conflicts, to the worker that resumed it', async () => {
      const workerA = new PrismaGitOperationRepository(client, { workerId: 'worker-a' });
      const workerB = new PrismaGitOperationRepository(client, { workerId: 'worker-b' });
      const { project, owner } = await setupProjectAndUser();
      const pull = await workerA.enqueue({ projectId: project.id, kind: 'PULL', triggeredByUserId: owner.id });
      await workerA.claimNextQueued(30_000);
      await workerA.transition(pull.id, 'AWAITING_CONFLICT');
      await workerB.transition(pull.id, 'RUNNING');
      await goStale(client, pull.id.value);

      expect(await workerA.claimNextQueued(30_000)).toBeNull();
      expect(await workerB.claimNextQueued(30_000)).toHaveProperty('id.value', pull.id.value);
    });
  });

  describe('one active operation per project (GitOperation_one_active_per_project partial-unique index)', () => {
    it('rejects enqueuing a second active operation for a project that already has one, mapping P2002 to GitOperationInProgressError', async () => {
      const { project, owner } = await setupProjectAndUser();
      await repo.enqueue({ projectId: project.id, kind: 'PUSH', triggeredByUserId: owner.id });

      // The first enqueue leaves a QUEUED (active) row; the partial-unique index makes a second active
      // INSERT for the same project a Postgres unique violation (P2002), which the adapter maps to the
      // same GitOperationInProgressError withGuard reports — the raw Prisma error must not escape.
      await expect(
        repo.enqueue({ projectId: project.id, kind: 'PULL', triggeredByUserId: owner.id }),
      ).rejects.toBeInstanceOf(GitOperationInProgressError);
    });

    it('still rejects when the existing active operation is RUNNING or AWAITING_CONFLICT, not only QUEUED', async () => {
      const { project, owner } = await setupProjectAndUser();
      const enqueued = await repo.enqueue({ projectId: project.id, kind: 'PULL', triggeredByUserId: owner.id });
      await repo.claimNextQueued(30_000); // → RUNNING (still an active state under the index predicate)

      await expect(
        repo.enqueue({ projectId: project.id, kind: 'PUSH', triggeredByUserId: owner.id }),
      ).rejects.toBeInstanceOf(GitOperationInProgressError);

      await repo.transition(enqueued.id, 'AWAITING_CONFLICT'); // still active under the index predicate
      await expect(
        repo.enqueue({ projectId: project.id, kind: 'PUSH', triggeredByUserId: owner.id }),
      ).rejects.toBeInstanceOf(GitOperationInProgressError);
    });

    it('allows a new enqueue once the prior operation has reached a terminal state (SUCCEEDED does not block)', async () => {
      const { project, owner } = await setupProjectAndUser();
      const first = await repo.enqueue({ projectId: project.id, kind: 'PUSH', triggeredByUserId: owner.id });
      await repo.claimNextQueued(30_000);
      const terminal = await repo.transition(first.id, 'SUCCEEDED');
      expect(terminal.success).toBe(true);

      // A terminal (SUCCEEDED) row is outside the index's partial predicate, so it no longer occupies
      // the project's single active slot — a fresh enqueue must succeed rather than conflict.
      const second = await repo.enqueue({ projectId: project.id, kind: 'PULL', triggeredByUserId: owner.id });
      expect(second.state).toBe('QUEUED');
      expect(second.id.value).not.toBe(first.id.value);
    });

    it('allows a new enqueue after a FAILED operation too', async () => {
      const { project, owner } = await setupProjectAndUser();
      const first = await repo.enqueue({ projectId: project.id, kind: 'PUSH', triggeredByUserId: owner.id });
      await repo.claimNextQueued(30_000);
      await repo.transition(first.id, 'FAILED', { errorCode: 'REPOSITORY_UNREACHABLE' });

      const second = await repo.enqueue({ projectId: project.id, kind: 'PULL', triggeredByUserId: owner.id });
      expect(second.state).toBe('QUEUED');
    });
  });

  describe('withdrawQueuedFetch', () => {
    it('ends a refresh still waiting in the queue, freeing the project at once', async () => {
      const { project, owner } = await setupProjectAndUser();
      const fetch = await repo.enqueue({ projectId: project.id, kind: 'FETCH', triggeredByUserId: owner.id });

      expect(await repo.withdrawQueuedFetch(project.id)).toBe(true);

      expect(await repo.findActiveOperation(project.id)).toBeNull();
      const ended = await repo.findById(fetch.id);
      expect(ended?.state).toBe('ABORTED');
      expect(ended?.finishedAt).not.toBeNull();
      expect(await repo.claimNextQueued(30_000)).toBeNull();
    });

    it('leaves a running refresh, every other kind of operation and other projects alone', async () => {
      const { project, owner } = await setupProjectAndUser();
      const other = createTestProject();
      await projectRepo.save(other);
      await repo.enqueue({ projectId: project.id, kind: 'FETCH', triggeredByUserId: owner.id });
      await repo.claimNextQueued(30_000);
      await repo.enqueue({ projectId: other.id, kind: 'PULL', triggeredByUserId: owner.id });

      expect(await repo.withdrawQueuedFetch(project.id)).toBe(false);
      expect(await repo.withdrawQueuedFetch(other.id)).toBe(false);

      const running = await repo.findActiveOperation(project.id);
      const queued = await repo.findActiveOperation(other.id);
      expect([running?.state, queued?.state]).toEqual(['RUNNING', 'QUEUED']);
    });
  });

  describe('heartbeat', () => {
    it('refreshes heartbeatAt on the underlying row', async () => {
      const { project, owner } = await setupProjectAndUser();
      const enqueued = await repo.enqueue({ projectId: project.id, kind: 'COMMIT', triggeredByUserId: owner.id });
      const claimed = await repo.claimNextQueued(30_000);
      const beforeRefresh = claimed!.heartbeatAt!.getTime();
      await wait(20);

      expect(await repo.heartbeat(enqueued.id)).toBe(true);

      const row = await client.gitOperation.findUniqueOrThrow({ where: { id: enqueued.id.value } });
      expect(row.heartbeatAt).not.toBeNull();
      expect(row.heartbeatAt!.getTime()).toBeGreaterThan(beforeRefresh);
    });

    it('is a no-op for an operation id that does not exist', async () => {
      const { project, owner } = await setupProjectAndUser();
      const enqueued = await repo.enqueue({ projectId: project.id, kind: 'COMMIT', triggeredByUserId: owner.id });
      await client.gitOperation.delete({ where: { id: enqueued.id.value } });

      await expect(repo.heartbeat(enqueued.id)).resolves.toBe(false);
    });

    it('tells a worker whose operation another one claimed since, and leaves that one its operation', async () => {
      const { project, owner } = await setupProjectAndUser();
      await repo.enqueue({ projectId: project.id, kind: 'PULL', triggeredByUserId: owner.id });
      const stalled = await repo.claimNextQueued(30_000);
      await client.gitOperation.update({ where: { id: stalled!.id.value }, data: { heartbeatAt: new Date(0) } });
      const successor = await repo.claimNextQueued(30_000);

      expect(successor!.id.value).toBe(stalled!.id.value);
      expect(successor!.claimId).not.toBe(stalled!.claimId);
      expect(await repo.heartbeat(stalled!.id, stalled!.claimId!)).toBe(false);
      const refused = await repo.transition(stalled!.id, 'FAILED', { errorCode: 'late', claimId: stalled!.claimId! });
      expect(refused.success).toBe(false);

      expect(await repo.heartbeat(successor!.id, successor!.claimId!)).toBe(true);
      const ended = await repo.transition(successor!.id, 'SUCCEEDED', { claimId: successor!.claimId! });
      expect(ended).toMatchObject({ success: true, value: { state: 'SUCCEEDED', errorCode: null } });
    });

    it('gives an operation resumed after its conflicts a claim of its own', async () => {
      const { project, owner } = await setupProjectAndUser();
      await repo.enqueue({ projectId: project.id, kind: 'PULL', triggeredByUserId: owner.id });
      const claimed = await repo.claimNextQueued(30_000);
      await repo.transition(claimed!.id, 'AWAITING_CONFLICT', { claimId: claimed!.claimId! });

      const resumed = await repo.transition(claimed!.id, 'RUNNING');

      if (!resumed.success) throw resumed.error;
      expect(resumed.value.claimId).not.toBe(claimed!.claimId);
      expect(await repo.heartbeat(claimed!.id, resumed.value.claimId!)).toBe(true);
    });
  });

  describe('begin', () => {
    it('records an operation that is running and held from the start, also while its caller guards the project', async () => {
      const { project, owner } = await setupProjectAndUser();

      const guarded = await repo.withGuard(project.id, () =>
        repo.begin({ projectId: project.id, kind: 'DISCARD', triggeredByUserId: owner.id }), { purpose: 'COMMIT' },
      );

      if (!guarded.success) throw guarded.error;
      expect(guarded.value).toMatchObject({ kind: 'DISCARD', state: 'RUNNING' });
      expect(await repo.heartbeat(guarded.value.id, guarded.value.claimId!)).toBe(true);
      await expect(repo.enqueue({ projectId: project.id, kind: 'PULL', triggeredByUserId: owner.id })).rejects.toBeInstanceOf(
        GitOperationInProgressError,
      );
      await expect(repo.begin({ projectId: project.id, kind: 'DISCARD', triggeredByUserId: owner.id })).rejects.toBeInstanceOf(
        GitOperationInProgressError,
      );
      await repo.transition(guarded.value.id, 'SUCCEEDED');
    });

    it('reports a project that does not exist', async () => {
      const { owner } = await setupProjectAndUser();
      await expect(
        repo.begin({ projectId: ProjectId.create(randomUUID()), kind: 'DISCARD', triggeredByUserId: owner.id }),
      ).rejects.toBeInstanceOf(ProjectNotFoundError);
    });
  });

  describe('a guard whose lease was taken over', () => {
    it('can tell so before each thing it does', async () => {
      const { project } = await setupProjectAndUser();
      const held: boolean[] = [];
      const watching = new PrismaGitOperationRepository(client, {
        runGuarded: async (isStillHeld, work) => {
          held.push(await isStillHeld());
          const value = await work();
          held.push(await isStillHeld());
          return value;
        },
      });

      await watching.withGuard(project.id, () =>
        client.gitProjectLock.update({ where: { projectId: project.id.value }, data: { holderId: randomUUID() } }), { purpose: 'COMMIT' },
      );

      expect(held).toEqual([true, false]);
    });
  });

  describe('transition', () => {
    it('moves a RUNNING operation to SUCCEEDED, setting progress to 100 and finishedAt', async () => {
      const { project, owner } = await setupProjectAndUser();
      const enqueued = await repo.enqueue({ projectId: project.id, kind: 'PUSH', triggeredByUserId: owner.id });
      await repo.claimNextQueued(30_000);

      const result = await repo.transition(enqueued.id, 'SUCCEEDED');

      expect(result.success).toBe(true);
      expect(result.success && result.value.state).toBe('SUCCEEDED');
      expect(result.success && result.value.progress).toBe(100);
      expect(result.success && result.value.finishedAt).not.toBeNull();
      expect(result.success && result.value.errorCode).toBeNull();
    });

    it('moves a RUNNING operation to FAILED, recording the given errorCode', async () => {
      const { project, owner } = await setupProjectAndUser();
      const enqueued = await repo.enqueue({ projectId: project.id, kind: 'PUSH', triggeredByUserId: owner.id });
      await repo.claimNextQueued(30_000);

      const result = await repo.transition(enqueued.id, 'FAILED', { errorCode: 'REPOSITORY_UNREACHABLE' });

      expect(result.success).toBe(true);
      expect(result.success && result.value.state).toBe('FAILED');
      expect(result.success && result.value.errorCode).toBe('REPOSITORY_UNREACHABLE');
    });

    it('tells whether a git worker holds the project guard right now for a given purpose, as a connect does', async () => {
      const worker = new PrismaGitOperationRepository(client, { workerId: 'worker-a' });
      const { project } = await setupProjectAndUser();
      const seenWhileHeld: Array<[boolean, boolean]> = [];
      const look = async () => {
        seenWhileHeld.push([
          await repo.isGuardedByWorkerFor(project.id, 'CONNECT'),
          await repo.isGuardedByWorkerFor(project.id, 'COMMIT'),
        ]);
      };

      await worker.withGuard(project.id, look, { purpose: 'CONNECT' });
      await worker.withGuard(project.id, look, { purpose: 'COMMIT' });
      await repo.withGuard(project.id, look, { purpose: 'CONNECT' });

      // A worker's connect, a worker's commit, then a lease the API holds, which no worker's work is behind.
      expect(seenWhileHeld).toEqual([
        [true, false],
        [false, true],
        [false, false],
      ]);
      expect(await repo.isGuardedByWorkerFor(project.id, 'CONNECT')).toBe(false);
    });

    it('records what the holder of the project guard is doing, and that an operation is being queued', async () => {
      const { project, owner } = await setupProjectAndUser();
      const purposes: Array<string | null | undefined> = [];
      const leasePurpose = async () => {
        const lease = await client.gitProjectLock.findUnique({ where: { projectId: project.id.value } });
        return lease?.purpose;
      };

      await repo.withGuard(project.id, async () => purposes.push(await leasePurpose()), { purpose: 'DISCARD' });
      await repo.enqueue({
        projectId: project.id,
        kind: 'PULL',
        triggeredByUserId: owner.id,
        beforeQueued: async () => {
          purposes.push(await leasePurpose());
        },
      });

      expect(purposes).toEqual(['DISCARD', 'ENQUEUE']);
    });

    it('moves a RUNNING operation to ABORTED, recording why it was refused', async () => {
      const { project, owner } = await setupProjectAndUser();
      const begun = await repo.begin({ projectId: project.id, kind: 'DISCARD', triggeredByUserId: owner.id });

      const result = await repo.transition(begun.id, 'ABORTED', { errorCode: 'ChangesOutdatedError' });

      expect(result.success && result.value.state).toBe('ABORTED');
      expect(result.success && result.value.errorCode).toBe('ChangesOutdatedError');
      const reread = await repo.findById(begun.id);
      expect(reread?.errorCode).toBe('ChangesOutdatedError');
    });

    it('moves a RUNNING operation to AWAITING_CONFLICT, then back to RUNNING on resolve', async () => {
      const { project, owner } = await setupProjectAndUser();
      const enqueued = await repo.enqueue({ projectId: project.id, kind: 'PULL', triggeredByUserId: owner.id });
      await repo.claimNextQueued(30_000);

      const toConflict = await repo.transition(enqueued.id, 'AWAITING_CONFLICT');
      expect(toConflict.success && toConflict.value.state).toBe('AWAITING_CONFLICT');
      expect(toConflict.success && toConflict.value.finishedAt).toBeNull();

      const resumed = await repo.transition(enqueued.id, 'RUNNING');
      expect(resumed.success && resumed.value.state).toBe('RUNNING');
    });

    it('rejects an illegal transition (still QUEUED), leaving the row unchanged', async () => {
      const { project, owner } = await setupProjectAndUser();
      const enqueued = await repo.enqueue({ projectId: project.id, kind: 'PUSH', triggeredByUserId: owner.id });

      const result = await repo.transition(enqueued.id, 'SUCCEEDED');

      expect(result.success).toBe(false);
      const row = await client.gitOperation.findUniqueOrThrow({ where: { id: enqueued.id.value } });
      expect(row.state).toBe('QUEUED');
    });

    it('rejects a transition on an operation id that does not exist', async () => {
      const { project, owner } = await setupProjectAndUser();
      const enqueued = await repo.enqueue({ projectId: project.id, kind: 'PUSH', triggeredByUserId: owner.id });
      await client.gitOperation.delete({ where: { id: enqueued.id.value } });

      const result = await repo.transition(enqueued.id, 'SUCCEEDED');

      expect(result.success).toBe(false);
      expect(!result.success && result.error.fromState).toBeNull();
    });
  });

  describe('whether git is at work in the files of a project', () => {
    it('is so exactly while a content-changing operation runs, not while one waits in the queue or for a decision', async () => {
      const monitor = new PrismaGitContentChangeMonitor(client);
      const { project, owner } = await setupProjectAndUser();
      const other = createTestProject();
      await projectRepo.save(other);
      expect(await monitor.isChangingContent(project.id)).toBe(false);

      const pull = await repo.enqueue({ projectId: project.id, kind: 'PULL', triggeredByUserId: owner.id });
      expect(await monitor.isChangingContent(project.id)).toBe(false);
      await repo.claimNextQueued(30_000);
      expect(await monitor.isChangingContent(project.id)).toBe(true);
      expect(await monitor.isChangingContent(other.id)).toBe(false);
      await repo.transition(pull.id, 'AWAITING_CONFLICT');
      expect(await monitor.isChangingContent(project.id)).toBe(false);
      await repo.transition(pull.id, 'RUNNING');
      expect(await monitor.isChangingContent(project.id)).toBe(true);
      await repo.transition(pull.id, 'SUCCEEDED');
      expect(await monitor.isChangingContent(project.id)).toBe(false);
    });

    it('is not so for an operation that only sends or reads', async () => {
      const { project, owner } = await setupProjectAndUser();
      await repo.enqueue({ projectId: project.id, kind: 'PUSH', triggeredByUserId: owner.id });
      await repo.claimNextQueued(30_000);

      expect(await new PrismaGitContentChangeMonitor(client).isChangingContent(project.id)).toBe(false);
    });

    it('is so while a guarded action such as a discard holds the project, but not once its lease ran out', async () => {
      const monitor = new PrismaGitContentChangeMonitor(client);
      const { project } = await setupConnectedProject();

      await repo.withGuard(project.id, async () => {
        expect(await monitor.isChangingContent(project.id)).toBe(true);
        await client.gitProjectLock.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
        expect(await monitor.isChangingContent(project.id)).toBe(false);
      }, { purpose: 'COMMIT' });

      expect(await monitor.isChangingContent(project.id)).toBe(false);
    });
  });

  describe('withGuard', () => {
    it('runs the action and returns its value when the project has no active operation', async () => {
      const { project } = await setupConnectedProject();

      const result = await repo.withGuard(project.id, async () => 'done', { purpose: 'COMMIT' });

      expect(result).toEqual({ success: true, value: 'done' });
    });

    it('fails with GitOperationInProgressError, without calling the action, when a queued operation is already active', async () => {
      const { project, owner } = await setupConnectedProject();
      await repo.enqueue({ projectId: project.id, kind: 'PUSH', triggeredByUserId: owner.id });
      const action = jest.fn(async () => 'should not run');

      const result = await repo.withGuard(project.id, action, { purpose: 'COMMIT' });

      expect(result.success).toBe(false);
      expect(!result.success && result.error).toBeInstanceOf(GitOperationInProgressError);
      expect(action).not.toHaveBeenCalled();
    });

    it('does not let one project’s active operation block another project', async () => {
      const { project: projectA, owner } = await setupConnectedProject();
      const { project: projectB } = await setupConnectedProject();
      await repo.enqueue({ projectId: projectA.id, kind: 'PUSH', triggeredByUserId: owner.id });

      const result = await repo.withGuard(projectB.id, async () => 'unblocked', { purpose: 'COMMIT' });

      expect(result).toEqual({ success: true, value: 'unblocked' });
    });

    it('two concurrent withGuard calls on the same project: exactly one runs, the other is refused', async () => {
      const { project } = await setupConnectedProject();
      let running = 0;
      let sawOverlap = false;
      const action = async (label: string) => {
        running += 1;
        if (running > 1) sawOverlap = true;
        await wait(150); // widen the overlap window so a would-be race is unambiguous
        running -= 1;
        return label;
      };

      const [first, second] = await Promise.all([
        repo.withGuard(project.id, () => action('first'), { purpose: 'COMMIT' }),
        repo.withGuard(project.id, () => action('second'), { purpose: 'COMMIT' }),
      ]);

      const results = [first, second];
      const successes = results.filter((r) => r.success);
      const failures = results.filter((r) => !r.success);
      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);
      expect(failures[0].success === false && failures[0].error).toBeInstanceOf(GitOperationInProgressError);
      // The guard actually serialized the two actions rather than merely racing to a lucky outcome.
      expect(sawOverlap).toBe(false);

      // The guard itself writes nothing: the row's data is unchanged.
      const row = await client.gitRepository.findUniqueOrThrow({ where: { projectId: project.id.value } });
      expect(row.currentBranch).toBe('main');
    });

    it('propagates the action’s own error rather than turning it into a Result', async () => {
      const { project } = await setupConnectedProject();
      const boom = new Error('stage failed');

      await expect(
        repo.withGuard(project.id, async () => {
          throw boom;
        }, { purpose: 'COMMIT' }),
      ).rejects.toBe(boom);
    });

    describe('guarded actions that write through their own repositories (another connection)', () => {
      // The guard holds no transaction and no row lock, so nothing below can wait on it. A guard
      // that did block its own action would hang; these budgets turn that into a fast failure
      // instead of the suite-wide two-minute timeout. Every action finishes in milliseconds.
      const NO_DEADLOCK_BUDGET_MS = 10_000;

      it(
        'completes an action that deletes the project’s GitRepository row instead of blocking on the guard’s own lock',
        async () => {
          const { project } = await setupConnectedProject();
          const existing = await gitRepositoryRepo.findByProjectId(project.id);

          const result = await repo.withGuard(project.id, async () => {
            await gitRepositoryRepo.delete(existing!.id);
            return 'disconnected';
          }, { purpose: 'COMMIT' });

          expect(result).toEqual({ success: true, value: 'disconnected' });
          expect(await gitRepositoryRepo.findByProjectId(project.id)).toBeNull();
        },
        NO_DEADLOCK_BUDGET_MS,
      );

      it(
        'completes an action that rewrites the project’s GitRepository row instead of blocking on the guard’s own lock',
        async () => {
          const { project } = await setupConnectedProject();
          const existing = await gitRepositoryRepo.findByProjectId(project.id);

          const result = await repo.withGuard(project.id, async () => {
            await gitRepositoryRepo.save(
              createTestGitRepository(project.id, { id: existing!.id, currentBranch: 'feature', syncStatus: 'BEHIND' }),
            );
            return 'undone';
          }, { purpose: 'COMMIT' });

          expect(result).toEqual({ success: true, value: 'undone' });
          const row = await client.gitRepository.findUniqueOrThrow({ where: { projectId: project.id.value } });
          expect(row.currentBranch).toBe('feature');
          expect(row.syncStatus).toBe('BEHIND');
        },
        NO_DEADLOCK_BUDGET_MS,
      );

      it(
        'lets DisconnectRepositoryUseCase remove the credential and the repository link against the real adapters',
        async () => {
          const { project, owner } = await setupConnectedProject();
          await new PrismaProjectMemberRepository(client).addMember(
            createTestProjectMember(project.id, owner.id, { role: Role.create('owner') }),
          );
          const credentialStore = new PrismaGitCredentialStore(
            client,
            new SessionEncryption({ encryptionKey: CREDENTIAL_KEY }),
          );
          await credentialStore.save(project.id, {
            token: 'ghp_disconnectTestToken',
            provider: GitProvider.create('github'),
            createdByUserId: owner.id,
          });
          const useCase = new DisconnectRepositoryUseCase(
            new PrismaProjectMemberRepository(client),
            new PrismaAuditLogRepository(client),
            gitRepositoryRepo,
            credentialStore,
            repo,
          );

          const result = await useCase.execute({ actorId: owner.id, projectId: project.id });

          expect(result).toEqual({ success: true, value: { ok: true } });
          expect(await gitRepositoryRepo.findByProjectId(project.id)).toBeNull();
          expect(await client.gitCredential.findUnique({ where: { projectId: project.id.value } })).toBeNull();
        },
        NO_DEADLOCK_BUDGET_MS,
      );

      it(
        'completes an undo-shaped action that reads operation history, writes the GitOperation table and rewrites the GitRepository row',
        async () => {
          const { project, owner } = await setupConnectedProject();
          const pulled = await seedSucceeded(project, owner, 'PULL');
          const existing = await gitRepositoryRepo.findByProjectId(project.id);
          const { project: otherProject } = await setupProjectAndUser();

          const result = await repo.withGuard(project.id, async () => {
            const recent = await repo.findRecentByKinds(project.id, ['PULL', 'BRANCH_SWITCH'], 5);
            await repo.createConflict({ operationId: pulled.id, path: 'notes.adoc' });
            await client.gitOperation.update({ where: { id: pulled.id.value }, data: { progress: 100 } });
            await repo.enqueue({ projectId: otherProject.id, kind: 'FETCH', triggeredByUserId: owner.id });
            await gitRepositoryRepo.save(
              createTestGitRepository(project.id, { id: existing!.id, currentBranch: 'before-pull' }),
            );
            return recent.map((operation) => operation.id.value);
          }, { purpose: 'COMMIT' });

          expect(result).toEqual({ success: true, value: [pulled.id.value] });
          const row = await client.gitRepository.findUniqueOrThrow({ where: { projectId: project.id.value } });
          expect(row.currentBranch).toBe('before-pull');
          expect(await repo.listConflicts(pulled.id)).toHaveLength(1);
          expect(await repo.findActiveOperation(otherProject.id)).not.toBeNull();
        },
        NO_DEADLOCK_BUDGET_MS,
      );

      it(
        'holds no database transaction open while the guarded action runs',
        async () => {
          const { project } = await setupConnectedProject();
          const held = holdOpen();

          const guarded = repo.withGuard(project.id, async () => {
            held.markEntered();
            await held.released;
            return 'done';
          }, { purpose: 'COMMIT' });
          await held.entered;
          const openTransactions = await client.$queryRaw<{ count: number }[]>`
          SELECT count(*)::int AS "count" FROM pg_stat_activity
          WHERE datname = current_database() AND state LIKE 'idle in transaction%'
        `;
          held.release();

          expect(openTransactions[0]?.count).toBe(0);
          expect(await guarded).toEqual({ success: true, value: 'done' });
        },
        NO_DEADLOCK_BUDGET_MS,
      );

      it('still refuses a second guard on the same project while the first’s action is writing the GitRepository row', async () => {
        const { project } = await setupConnectedProject();
        const existing = await gitRepositoryRepo.findByProjectId(project.id);
        const held = holdOpen();
        const secondAction = jest.fn(async () => 'should not run');

        const first = repo.withGuard(project.id, async () => {
          await gitRepositoryRepo.save(createTestGitRepository(project.id, { id: existing!.id, syncStatus: 'AHEAD' }));
          held.markEntered();
          await held.released;
          return 'first';
        }, { purpose: 'COMMIT' });
        await held.entered;
        const second = repo.withGuard(project.id, secondAction, { purpose: 'COMMIT' });
        await wait(100); // let the second call reach the guard while the first still holds it
        held.release();

        expect(await first).toEqual({ success: true, value: 'first' });
        const secondResult = await second;
        expect(secondResult.success).toBe(false);
        expect(!secondResult.success && secondResult.error).toBeInstanceOf(GitOperationInProgressError);
        expect(secondAction).not.toHaveBeenCalled();
      });

      it('refuses an enqueue for the same project while a guarded action is in flight, and accepts it once the action is done', async () => {
        const { project, owner } = await setupConnectedProject();
        const held = holdOpen();

        const guarded = repo.withGuard(project.id, async () => {
          held.markEntered();
          await held.released;
          return 'committed';
        }, { purpose: 'COMMIT' });
        await held.entered;

        await expect(
          repo.enqueue({ projectId: project.id, kind: 'PULL', triggeredByUserId: owner.id }),
        ).rejects.toBeInstanceOf(GitOperationInProgressError);

        held.release();
        expect(await guarded).toEqual({ success: true, value: 'committed' });
        const enqueued = await repo.enqueue({ projectId: project.id, kind: 'PULL', triggeredByUserId: owner.id });
        expect(enqueued.state).toBe('QUEUED');
      });

      it('does not let a guarded action on one project block an enqueue or a guard on another project', async () => {
        const { project: projectA, owner } = await setupConnectedProject();
        const { project: projectB } = await setupConnectedProject();
        const held = holdOpen();

        const guarded = repo.withGuard(projectA.id, async () => {
          held.markEntered();
          await held.released;
          return 'a';
        }, { purpose: 'COMMIT' });
        await held.entered;

        const otherGuard = await repo.withGuard(projectB.id, async () => 'b', { purpose: 'COMMIT' });
        const otherEnqueue = await repo.enqueue({ projectId: projectB.id, kind: 'PULL', triggeredByUserId: owner.id });
        held.release();

        expect(otherGuard).toEqual({ success: true, value: 'b' });
        expect(otherEnqueue.state).toBe('QUEUED');
        expect(await guarded).toEqual({ success: true, value: 'a' });
      });
    });

    describe('guard and enqueue racing on the same project', () => {
      it('lets exactly one of a concurrent guard and enqueue proceed, whichever arrives first', async () => {
        const { owner } = await setupProjectAndUser();

        for (let round = 0; round < 10; round += 1) {
          const project = createTestProject();
          await projectRepo.save(project);
          const guard = guardHoldingFor(repo, project.id, 50);
          // Alternate which call is issued first, so both arrival orders are exercised.
          const [guardResult, enqueued] =
            round % 2 === 0
              ? await Promise.all([guard.run(), enqueueReportingRefusal(repo, project.id, owner.id)])
              : await Promise.all([enqueueReportingRefusal(repo, project.id, owner.id), guard.run()]).then(
                  ([enqueuedFirst, guardedSecond]): [typeof guardedSecond, boolean] => [guardedSecond, enqueuedFirst],
                );
          const guardedActionRan = guard.ran();

          expect([guardResult.success, enqueued].filter(Boolean)).toHaveLength(1);
          expect(guardedActionRan).toBe(guardResult.success);
          expect((await repo.findActiveOperation(project.id)) !== null).toBe(enqueued);
        }
      });
    });

    describe('the project guard lease (crash safety and several processes)', () => {
      it('takes over the lease a crashed holder left behind once it has expired, for a guard and an enqueue alike', async () => {
        const { project, owner } = await setupConnectedProject();
        await leaveLeaseBehind(client, project.id.value, new Date(Date.now() - 1000));

        expect(await repo.withGuard(project.id, async () => 'recovered', { purpose: 'COMMIT' })).toEqual({
          success: true,
          value: 'recovered',
        });

        await leaveLeaseBehind(client, project.id.value, new Date(Date.now() - 1000));
        const enqueued = await repo.enqueue({ projectId: project.id, kind: 'PULL', triggeredByUserId: owner.id });
        expect(enqueued.state).toBe('QUEUED');
        expect(await client.gitProjectLock.findUnique({ where: { projectId: project.id.value } })).toBeNull();
      });

      it('records which git worker holds the lease, and none for the API', async () => {
        const { project } = await setupConnectedProject();
        const worker = new PrismaGitOperationRepository(client, { workerId: 'git-worker-a' });
        const holders: (string | null | undefined)[] = [];
        const readHolder = async () => {
          const lease = await client.gitProjectLock.findUnique({ where: { projectId: project.id.value } });
          holders.push(lease?.workerId);
        };

        await worker.withGuard(project.id, readHolder, { purpose: 'COMMIT' });
        await repo.withGuard(project.id, readHolder, { purpose: 'COMMIT' });

        expect(holders).toEqual(['git-worker-a', null]);
      });

      it('never lets another worker or the API take over the expired lease of a git worker, which may only be suspended', async () => {
        const { project, owner } = await setupConnectedProject();
        const holderId = await leaveLeaseBehind(client, project.id.value, new Date(Date.now() - 60_000), 'git-worker-a');
        const otherWorker = new PrismaGitOperationRepository(client, { workerId: 'git-worker-b' });

        expect(await guardAndEnqueueLetIn(otherWorker, project.id, owner.id)).toEqual({ guarded: false, enqueued: false });
        expect(await guardAndEnqueueLetIn(repo, project.id, owner.id)).toEqual({ guarded: false, enqueued: false });
        expect(await repo.findActiveOperation(project.id)).toBeNull();
        expect(await client.gitProjectLock.findUnique({ where: { projectId: project.id.value } })).toMatchObject({
          holderId,
          workerId: 'git-worker-a',
        });
      });

      it('lets the same worker identity take over its own expired lease, as it does once restarted', async () => {
        const { project, owner } = await setupConnectedProject();
        await leaveLeaseBehind(client, project.id.value, new Date(Date.now() - 1000), 'git-worker-a');
        const restarted = new PrismaGitOperationRepository(client, { workerId: 'git-worker-a' });

        expect(await guardAndEnqueueLetIn(restarted, project.id, owner.id)).toEqual({ guarded: true, enqueued: true });
      });

      it('waits for an unexpired lease even when it is the worker’s own identity', async () => {
        const { project, owner } = await setupConnectedProject();
        await leaveLeaseBehind(client, project.id.value, new Date(Date.now() + 60_000), 'git-worker-a');
        const restarted = new PrismaGitOperationRepository(client, { workerId: 'git-worker-a' });

        expect(await guardAndEnqueueLetIn(restarted, project.id, owner.id)).toEqual({ guarded: false, enqueued: false });
      });

      it('lets a git worker take over an expired lease the API held', async () => {
        const { project, owner } = await setupConnectedProject();
        await leaveLeaseBehind(client, project.id.value, new Date(Date.now() - 1000));
        const worker = new PrismaGitOperationRepository(client, { workerId: 'git-worker-b' });

        expect(await guardAndEnqueueLetIn(worker, project.id, owner.id)).toEqual({ guarded: true, enqueued: true });
      });

      it('does not take over its own expired lease while an action of this same process still holds it', async () => {
        const { project, owner } = await setupConnectedProject();
        const worker = new PrismaGitOperationRepository(client, { workerId: 'git-worker-a' });
        const held = holdOpen();

        const guarded = worker.withGuard(project.id, async () => {
          held.markEntered();
          await held.released;
          return 'still running';
        }, { purpose: 'COMMIT' });
        await held.entered;
        // Renewals that did not get through for a whole lease lifetime, a database outage for instance.
        await client.gitProjectLock.update({
          where: { projectId: project.id.value },
          data: { expiresAt: new Date(Date.now() - 1000) },
        });
        const contending = await guardAndEnqueueLetIn(worker, project.id, owner.id);
        held.release();

        expect(contending).toEqual({ guarded: false, enqueued: false });
        expect(await guarded).toEqual({ success: true, value: 'still running' });
      });

      it('queues nothing once its lease was taken over, however late the insert arrives', async () => {
        const { project, owner } = await setupConnectedProject();

        const queued = repo.enqueue({
          projectId: project.id,
          kind: 'PULL',
          triggeredByUserId: owner.id,
          // Stands in for a holder that stalled after deciding to queue, long enough to be taken over.
          beforeQueued: async () => {
            await client.gitProjectLock.update({
              where: { projectId: project.id.value },
              data: { holderId: randomUUID(), workerId: 'git-worker-b' },
            });
          },
        });

        await expect(queued).rejects.toBeInstanceOf(GitOperationInProgressError);
        expect(await repo.findActiveOperation(project.id)).toBeNull();
      });

      it('refuses a guard and an enqueue while another holder’s lease has not expired', async () => {
        const { project, owner } = await setupConnectedProject();
        await leaveLeaseBehind(client, project.id.value, new Date(Date.now() + 60_000));
        const action = jest.fn(async () => 'should not run');

        const result = await repo.withGuard(project.id, action, { purpose: 'COMMIT' });

        expect(!result.success && result.error).toBeInstanceOf(GitOperationInProgressError);
        expect(action).not.toHaveBeenCalled();
        await expect(
          repo.enqueue({ projectId: project.id, kind: 'PULL', triggeredByUserId: owner.id }),
        ).rejects.toBeInstanceOf(GitOperationInProgressError);
        expect(await repo.findActiveOperation(project.id)).toBeNull();
      });

      it('keeps renewing the lease, so an action outliving the lease lifetime is never taken over', async () => {
        const { project, owner } = await setupConnectedProject();
        const shortLease = { guardLeaseTtlMs: 400, guardLeaseRenewEveryMs: 100 };
        const holder = new PrismaGitOperationRepository(client, shortLease);
        const contender = new PrismaGitOperationRepository(client, shortLease);
        const held = holdOpen();

        const guarded = holder.withGuard(project.id, async () => {
          held.markEntered();
          await held.released;
          return 'long action';
        }, { purpose: 'COMMIT' });
        await held.entered;
        await wait(1200); // three lease lifetimes
        const contendingGuard = await contender.withGuard(project.id, async () => 'should not run', { purpose: 'COMMIT' });
        const contendingEnqueue = contender
          .enqueue({ projectId: project.id, kind: 'PULL', triggeredByUserId: owner.id })
          .then(
            () => 'enqueued',
            (error: unknown) => error,
          );
        expect(await contendingEnqueue).toBeInstanceOf(GitOperationInProgressError);
        held.release();

        expect(contendingGuard.success).toBe(false);
        expect(await guarded).toEqual({ success: true, value: 'long action' });
        expect(await client.gitProjectLock.findUnique({ where: { projectId: project.id.value } })).toBeNull();
      });

      it('releases the lease when the guarded action throws', async () => {
        const { project } = await setupConnectedProject();

        await expect(
          repo.withGuard(project.id, async () => {
            throw new Error('commit failed');
          }, { purpose: 'COMMIT' }),
        ).rejects.toThrow('commit failed');

        expect(await client.gitProjectLock.findUnique({ where: { projectId: project.id.value } })).toBeNull();
        expect(await repo.withGuard(project.id, async () => 'next', { purpose: 'COMMIT' })).toEqual({ success: true, value: 'next' });
      });

      it('does not release a lease another holder has since taken over', async () => {
        const { project } = await setupConnectedProject();
        const successor = randomUUID();

        await repo.withGuard(project.id, async () => {
          // What a takeover looks like from the database once this holder was presumed dead.
          await client.gitProjectLock.update({ where: { projectId: project.id.value }, data: { holderId: successor } });
          return 'done';
        }, { purpose: 'COMMIT' });

        const lease = await client.gitProjectLock.findUnique({ where: { projectId: project.id.value } });
        expect(lease?.holderId).toBe(successor);
      });

      it('excludes a guard and an enqueue issued from a second process with its own connection pool', async () => {
        const { project, owner } = await setupConnectedProject();
        const secondProcessClient = new PrismaClient({
          adapter: new PrismaPg(
            `postgresql://test:test@${container.container.getHost()}:${container.container.getMappedPort(5432)}/test`,
          ),
        });
        const secondProcess = new PrismaGitOperationRepository(secondProcessClient);
        const held = holdOpen();

        try {
          const guarded = repo.withGuard(project.id, async () => {
            held.markEntered();
            await held.released;
            return 'first process';
          }, { purpose: 'COMMIT' });
          await held.entered;
          const otherGuard = await secondProcess.withGuard(project.id, async () => 'should not run', { purpose: 'COMMIT' });
          const otherEnqueue = await secondProcess
            .enqueue({ projectId: project.id, kind: 'PULL', triggeredByUserId: owner.id })
            .then(
              () => 'enqueued',
              (error: unknown) => error,
            );
          held.release();

          expect(!otherGuard.success && otherGuard.error).toBeInstanceOf(GitOperationInProgressError);
          expect(otherEnqueue).toBeInstanceOf(GitOperationInProgressError);
          expect(await guarded).toEqual({ success: true, value: 'first process' });
          expect(await secondProcess.withGuard(project.id, async () => 'second process', { purpose: 'COMMIT' })).toEqual({
            success: true,
            value: 'second process',
          });
        } finally {
          await secondProcessClient.$disconnect();
        }
      });
    });

    it('regression: with excludeOperationId given (a worker-claimed operation running its own use case), does not self-conflict and runs action to completion', async () => {
      const { project, owner } = await setupConnectedProject();
      const enqueued = await repo.enqueue({ projectId: project.id, kind: 'INITIALIZE', triggeredByUserId: owner.id });
      const claimed = await repo.claimNextQueued(30_000);
      expect(claimed?.id.value).toBe(enqueued.id.value);
      expect(claimed?.state).toBe('RUNNING'); // sanity: genuinely active, not still QUEUED

      const result = await repo.withGuard(project.id, async () => 'done', { purpose: 'INITIALIZE', excludeOperationId: claimed!.id });

      expect(result).toEqual({ success: true, value: 'done' });
    });

    it('regression: with excludeOperationId given, an action that itself writes the project’s GitRepository row does not deadlock against the guard (the async-INITIALIZE self-deadlock this fix closes)', async () => {
      // withGuard once ran `action` INSIDE a SERIALIZABLE transaction that had already
      // self-touched (locked) this same GitRepository row; an action writing that row via the
      // global client would then block on its own enclosing transaction's lock until the
      // transaction's timeout. When excludeOperationId is given, `action` runs outside any
      // transaction, so this write is a normal, fast, uncontended UPDATE.
      const { project, owner } = await setupConnectedProject();
      await repo.enqueue({ projectId: project.id, kind: 'INITIALIZE', triggeredByUserId: owner.id });
      const claimed = await repo.claimNextQueued(30_000);
      const existing = await gitRepositoryRepo.findByProjectId(project.id);

      const result = await repo.withGuard(
        project.id,
        async () => {
          await gitRepositoryRepo.save(
            createTestGitRepository(project.id, {
              id: existing!.id,
              syncStatus: 'AHEAD',
              currentBranch: existing!.currentBranch,
            }),
          );
          return 'published';
        },
        { purpose: 'INITIALIZE', excludeOperationId: claimed!.id },
      );

      expect(result).toEqual({ success: true, value: 'published' });
      const row = await client.gitRepository.findUniqueOrThrow({ where: { projectId: project.id.value } });
      expect(row.syncStatus).toBe('AHEAD');
    });

    it('regression: on the excludeOperationId (async) path, propagates the action’s own error unchanged rather than turning it into a Result', async () => {
      const { project, owner } = await setupConnectedProject();
      await repo.enqueue({ projectId: project.id, kind: 'INITIALIZE', triggeredByUserId: owner.id });
      const claimed = await repo.claimNextQueued(30_000);
      const boom = new Error('publish failed');

      await expect(
        repo.withGuard(
          project.id,
          async () => {
            throw boom;
          },
          { purpose: 'INITIALIZE', excludeOperationId: claimed!.id },
        ),
      ).rejects.toBe(boom);
    });
  });

  describe('conflict CRUD', () => {
    it('round-trips a created conflict through list and get', async () => {
      const { project, owner } = await setupProjectAndUser();
      const operation = await repo.enqueue({ projectId: project.id, kind: 'PULL', triggeredByUserId: owner.id });

      const created = await repo.createConflict({ operationId: operation.id, path: 'docs/intro.adoc' });

      expect(created.resolved).toBe(false);
      expect(created.resolution).toBeNull();
      expect(created.isBinary).toBe(false);
      expect(await repo.getConflict(created.id)).toEqual(created);
      expect(await repo.listConflicts(operation.id)).toEqual([created]);
    });

    it('re-opens the conflict already recorded for a path instead of adding another', async () => {
      const { project, owner } = await setupProjectAndUser();
      const operation = await repo.enqueue({ projectId: project.id, kind: 'PULL', triggeredByUserId: owner.id });
      const created = await repo.createConflict({ operationId: operation.id, path: 'docs/intro.adoc' });
      await repo.createConflict({ operationId: operation.id, path: 'docs/outro.adoc' });
      await repo.resolveConflict(operation.id, 'docs/intro.adoc', 'ours');
      await repo.resolveConflict(operation.id, 'docs/outro.adoc', 'theirs');

      const reopened = await repo.createConflict({ operationId: operation.id, path: 'docs/intro.adoc', isBinary: true });

      expect(reopened.id).toEqual(created.id);
      expect(reopened).toMatchObject({ resolved: false, resolution: null, isBinary: true });
      const listed = await repo.listConflicts(operation.id);
      expect(listed.map(({ path, resolution }) => ({ path, resolution }))).toEqual([
        { path: 'docs/intro.adoc', resolution: null },
        { path: 'docs/outro.adoc', resolution: 'theirs' },
      ]);
    });

    it('lists only the conflicts belonging to the requested operation', async () => {
      const { project: projectA, owner } = await setupProjectAndUser();
      const projectB = createTestProject();
      await projectRepo.save(projectB);
      const operationOne = await repo.enqueue({ projectId: projectA.id, kind: 'PULL', triggeredByUserId: owner.id });
      const operationTwo = await repo.enqueue({ projectId: projectB.id, kind: 'PULL', triggeredByUserId: owner.id });
      const conflictOne = await repo.createConflict({ operationId: operationOne.id, path: 'a.adoc' });
      await repo.createConflict({ operationId: operationTwo.id, path: 'b.adoc' });

      expect(await repo.listConflicts(operationOne.id)).toEqual([conflictOne]);
    });

    it('returns null for a conflict id that does not exist', async () => {
      const { project, owner } = await setupProjectAndUser();
      const operation = await repo.enqueue({ projectId: project.id, kind: 'PULL', triggeredByUserId: owner.id });
      const created = await repo.createConflict({ operationId: operation.id, path: 'gone.adoc' });

      await repo.clearConflicts(operation.id);

      expect(await repo.getConflict(created.id)).toBeNull();
    });

    it('clears every conflict recorded for an operation', async () => {
      const { project, owner } = await setupProjectAndUser();
      const operation = await repo.enqueue({ projectId: project.id, kind: 'PULL', triggeredByUserId: owner.id });
      await repo.createConflict({ operationId: operation.id, path: 'a.adoc' });
      await repo.createConflict({ operationId: operation.id, path: 'b.adoc', isBinary: true });

      await repo.clearConflicts(operation.id);

      expect(await repo.listConflicts(operation.id)).toEqual([]);
    });

    it('cascades away when the owning operation is deleted (onDelete: Cascade)', async () => {
      const { project, owner } = await setupProjectAndUser();
      const operation = await repo.enqueue({ projectId: project.id, kind: 'PULL', triggeredByUserId: owner.id });
      await repo.createConflict({ operationId: operation.id, path: 'a.adoc' });

      await client.gitOperation.delete({ where: { id: operation.id.value } });

      expect(await client.gitConflict.count({ where: { operationId: operation.id.value } })).toBe(0);
    });
  });

  describe('findMostRecentByKinds', () => {
    it('returns the most recently created operation whose kind is in the set, across kinds', async () => {
      const { project, owner } = await setupProjectAndUser();
      await seedSucceeded(project, owner, 'PULL');
      const switchOp = await seedSucceeded(project, owner, 'BRANCH_SWITCH');

      const found = await repo.findMostRecentByKinds(project.id, ['PULL', 'BRANCH_SWITCH']);

      expect(found?.id.value).toBe(switchOp.id.value);
      expect(found?.kind).toBe('BRANCH_SWITCH');
    });

    it('respects creation ordering: an older in-set kind wins once the newer op is out of the set', async () => {
      const { project, owner } = await setupProjectAndUser();
      const pullOp = await seedSucceeded(project, owner, 'PULL');
      // A newer PUSH is created but is not in the queried set, so the older PULL is still the answer.
      await seedSucceeded(project, owner, 'PUSH');

      const found = await repo.findMostRecentByKinds(project.id, ['PULL', 'BRANCH_SWITCH']);

      expect(found?.id.value).toBe(pullOp.id.value);
      expect(found?.kind).toBe('PULL');
    });

    it('scopes to the project, ignoring an in-set operation belonging to another project', async () => {
      const { project: projectA, owner } = await setupProjectAndUser();
      const projectB = createTestProject();
      await projectRepo.save(projectB);
      await seedSucceeded(projectA, owner, 'PULL');
      const otherPull = await seedSucceeded(projectB, owner, 'PULL');

      const found = await repo.findMostRecentByKinds(projectB.id, ['PULL', 'BRANCH_SWITCH']);

      expect(found?.id.value).toBe(otherPull.id.value);
    });

    it('returns null when the project has no operation of any queried kind', async () => {
      const { project, owner } = await setupProjectAndUser();
      await seedSucceeded(project, owner, 'PUSH');

      expect(await repo.findMostRecentByKinds(project.id, ['PULL', 'BRANCH_SWITCH'])).toBeNull();
    });

    it('breaks a same-createdAt tie deterministically by id (stable secondary sort), not by row order', async () => {
      const { project, owner } = await setupProjectAndUser();
      // Two terminal PULLs sharing the EXACT same createdAt — the partial-unique index only guards
      // ACTIVE rows, so both SUCCEEDED rows coexist. `createdAt desc` alone would leave the winner to
      // whatever order Postgres returns; the `id desc` secondary sort pins it to the greater id every
      // run, which is what makes the undo keep-selection deterministic (and agree with the fakes).
      const sameInstant = new Date('2026-01-01T00:00:00.000Z');
      const lowerId = '00000000-0000-4000-8000-000000000001';
      const higherId = 'ffffffff-0000-4000-8000-000000000002';
      for (const id of [lowerId, higherId]) {
        await client.gitOperation.create({
          data: {
            id,
            projectId: project.id.value,
            kind: 'PULL',
            state: 'SUCCEEDED',
            triggeredByUserId: owner.id.value,
            createdAt: sameInstant,
          },
        });
      }

      const found = await repo.findMostRecentByKinds(project.id, ['PULL', 'BRANCH_SWITCH']);
      expect(found?.id.value).toBe(higherId);

      // The full listing is ordered by the same stable key, so a same-instant pair is always
      // [higher-id, lower-id] — never a nondeterministic pairing.
      const recent = await repo.findRecentByKinds(project.id, ['PULL', 'BRANCH_SWITCH'], 10);
      expect(recent.map((op) => op.id.value)).toEqual([higherId, lowerId]);
    });
  });
});
