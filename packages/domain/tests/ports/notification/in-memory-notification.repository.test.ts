import { Notification, NotificationId, ProjectId, UserId } from '../../../src';
import { InMemoryNotificationRepository } from './in-memory-notification.repository';
import { describeNotificationRepositoryContract } from './notification-repository.contract';

const USERS = {
  alice: UserId.create('550e8400-e29b-41d4-a716-446655440091'),
  bob: UserId.create('550e8400-e29b-41d4-a716-446655440092'),
};
const PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440093');

const idsOf = (notices: Notification[]): string[] => notices.map((notice) => notice.id.value);

describeNotificationRepositoryContract(async () => {
  const repository = new InMemoryNotificationRepository();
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
