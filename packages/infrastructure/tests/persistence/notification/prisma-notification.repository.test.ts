import { PrismaClient } from '@prisma/client';
import { Notification, NotificationId, ProjectId, UserId } from '@asciidocollab/domain';
import { PrismaNotificationRepository } from '../../../src/persistence/notification/prisma-notification.repository';
import { PrismaProjectRepository } from '../../../src/persistence/project/prisma-project.repository';
import { PrismaUserRepository } from '../../../src/persistence/user/prisma-user.repository';
import { startTestContainer, stopTestContainer, TestContainer } from '../../helpers/prisma-test-container';
import { createTestProject, createTestUser } from '../../helpers/test-data';
import { describeNotificationRepositoryContract } from '../../../../domain/tests/ports/notification/notification-repository.contract';

const USERS = {
  alice: UserId.create('550e8400-e29b-41d4-a716-446655440091'),
  bob: UserId.create('550e8400-e29b-41d4-a716-446655440092'),
};
const PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440093');

let container: TestContainer;
let prisma: PrismaClient;

beforeAll(async () => {
  container = await startTestContainer();
  prisma = container.client;
});

afterAll(async () => {
  await stopTestContainer(container);
});

const idsOf = (notices: Notification[]): string[] => notices.map((notice) => notice.id.value);

describe('PrismaNotificationRepository', () => {
  describeNotificationRepositoryContract(async () => {
    await prisma.notification.deleteMany();
    await prisma.project.deleteMany();
    await prisma.user.deleteMany();
    const users = new PrismaUserRepository(prisma);
    for (const id of Object.values(USERS)) await users.save(createTestUser({ id }));
    await new PrismaProjectRepository(prisma).save(createTestProject({ id: PROJECT }));
    const repository = new PrismaNotificationRepository(prisma);
    return {
      saveMany: (inputs) =>
        repository.saveMany(
          inputs.map((input) =>
            Notification.create({
              id: NotificationId.create(input.id),
              userId: USERS[input.user],
              kind: 'MENTIONED',
              projectId: PROJECT,
              subjectType: 'ReviewComment',
              subjectId: input.id,
              text: 'Ana mentioned you in Book.',
              createdAt: input.createdAt,
              readAt: null,
            }),
          ),
        ),
      list: async (user, options) => idsOf(await repository.listForUser(USERS[user], options)),
      countUnread: (user) => repository.countUnread(USERS[user]),
      markRead: (user, ids, at) => repository.markRead(USERS[user], ids.map((id) => NotificationId.create(id)), at),
      markAllRead: (user, at) => repository.markAllRead(USERS[user], at),
    };
  });

  it('round-trips a notice without a project, and saves an empty batch as a no-op', async () => {
    await prisma.notification.deleteMany();
    const repository = new PrismaNotificationRepository(prisma);
    await repository.saveMany([]);
    const notice = Notification.create({
      id: NotificationId.create('550e8400-e29b-41d4-a716-446655440099'),
      userId: USERS.bob,
      kind: 'AGENT_IDLE_REVOKED',
      projectId: null,
      subjectType: 'AgentGrant',
      subjectId: 'grant-1',
      text: 'Writer lost access after 30 days without use.',
      createdAt: new Date('2026-12-01T10:00:00Z'),
      readAt: null,
    });
    await repository.saveMany([notice]);
    const [stored] = await repository.listForUser(USERS.bob, { unreadOnly: true, limit: 1 });
    expect(stored).toEqual(notice);
    expect(await repository.markRead(USERS.bob, [], new Date())).toBe(0);
  });
});
