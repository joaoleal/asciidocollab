import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { CONTENT_CHANGING_GIT_OPERATION_KINDS, ProjectId, UserId } from '@asciidocollab/domain';
import { PrismaGitContentChangeMonitor } from '../../../src/persistence/git/prisma-git-content-change-monitor';
import { PrismaGitOperationRepository } from '../../../src/persistence/git/prisma-git-operation.repository';
import { PrismaProjectContentWrites } from '../../../src/persistence/git/prisma-project-content-writes';
import { PrismaProjectRepository } from '../../../src/persistence/project/prisma-project.repository';
import { PrismaUserRepository } from '../../../src/persistence/user/prisma-user.repository';
import { startTestContainer, stopTestContainer, TestContainer } from '../../helpers/prisma-test-container';
import { createTestProject, createTestUser } from '../../helpers/test-data';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Begins `action` at an unpredictable moment, so that either side can be first. */
async function afterAWhile(action: () => Promise<void>): Promise<void> {
  await wait(Math.random() * 6);
  await action();
}

describe('PrismaProjectContentWrites', () => {
  let container: TestContainer;
  let prisma: PrismaClient;
  let writes: PrismaProjectContentWrites;
  let projectId: ProjectId;
  let userId: UserId;

  beforeAll(async () => {
    container = await startTestContainer();
    prisma = container.client;
  }, 60_000);

  afterAll(async () => {
    await stopTestContainer(container);
  });

  beforeEach(async () => {
    writes = new PrismaProjectContentWrites(prisma);
    const user = createTestUser();
    await new PrismaUserRepository(prisma).save(user);
    const project = createTestProject();
    await new PrismaProjectRepository(prisma).save(project);
    projectId = project.id;
    userId = user.id;
  });

  /** A write that lasts until the test ends it; resolves once it is announced and running. */
  async function runningWrite() {
    const { promise: end, resolve: finish } = Promise.withResolvers<void>();
    const { promise: started, resolve: start } = Promise.withResolvers<void>();
    const done = writes.during(projectId, async () => {
      start();
      await end;
      return 'written';
    });
    await started;
    return { finish, done };
  }

  const announced = () => prisma.projectContentWrite.count({ where: { projectId: projectId.value } });

  it('has nothing to wait for when nobody writes', async () => {
    expect(await writes.areFinished(projectId, 0)).toBe(true);
  });

  it('waits for a write that is running, and returns what that write returned', async () => {
    const write = await runningWrite();

    expect(await writes.areFinished(projectId, 0)).toBe(false);
    const waiting = writes.areFinished(projectId, 10_000);
    write.finish();

    expect(await waiting).toBe(true);
    expect(await write.done).toBe('written');
    expect(await announced()).toBe(0);
  });

  it('does not wait for writes to another project', async () => {
    const write = await runningWrite();
    expect(await writes.areFinished(ProjectId.create(randomUUID()), 0)).toBe(true);
    write.finish();
    await write.done;
  });

  it('counts a write that failed as over, and passes the failure on', async () => {
    const failing = writes.during(projectId, async () => {
      throw new Error('the disk is full');
    });

    await expect(failing).rejects.toThrow('the disk is full');
    expect(await writes.areFinished(projectId, 0)).toBe(true);
  });

  it('does not wait for a write whose process died, and removes what it left', async () => {
    await prisma.projectContentWrite.create({
      data: { id: randomUUID(), projectId: projectId.value, expiresAt: new Date(Date.now() - 1) },
    });

    expect(await writes.areFinished(projectId, 0)).toBe(true);
    expect(await announced()).toBe(0);
  });

  it('is not held up by writes that begin while it waits', async () => {
    const first = await runningWrite();
    const waiting = writes.areFinished(projectId, 10_000);
    // Long enough for the wait to have looked at who was writing.
    await wait(300);
    const second = await runningWrite();
    first.finish();

    expect(await waiting).toBe(true);
    second.finish();
    await Promise.all([first.done, second.done]);
  });

  it('keeps a write and a git operation apart, whichever of the two comes first', async () => {
    const operations = new PrismaGitOperationRepository(prisma);
    const monitor = new PrismaGitContentChangeMonitor(prisma);

    for (let round = 0; round < 40; round += 1) {
      let writing = 0;
      let isOverlapping = false;
      let isGitAtWork = false;
      const git = async () => {
        const { id } = await operations.begin({
          projectId,
          kind: CONTENT_CHANGING_GIT_OPERATION_KINDS[round % CONTENT_CHANGING_GIT_OPERATION_KINDS.length],
          triggeredByUserId: userId,
        });
        expect(await writes.areFinished(projectId, 10_000)).toBe(true);
        isGitAtWork = true;
        isOverlapping ||= writing > 0;
        await wait(3);
        isGitAtWork = false;
        await operations.transition(id, 'SUCCEEDED');
      };

      const writers = [1, 2].map(() =>
        afterAWhile(() =>
          writes.during(projectId, async () => {
            if (await monitor.isChangingContent(projectId)) return;
            writing += 1;
            await wait(3);
            isOverlapping ||= isGitAtWork;
            writing -= 1;
          }),
        ),
      );

      await Promise.all([afterAWhile(git), ...writers]);

      expect(isOverlapping).toBe(false);
    }
  }, 60_000);
});
