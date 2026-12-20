import { Notification } from '../../../src/entities/notification';
import { NotificationId } from '../../../src/value-objects/ids/notification-id';
import { UserId } from '../../../src/value-objects/ids/user-id';
import {
  NotificationListOptions,
  NotificationRepository,
} from '../../../src/ports/notification/notification.repository';

/**
 * Orders notices newest first, then by id descending, as the Prisma adapter does.
 *
 * @param a - One notice.
 * @param b - Another.
 * @returns The sort order.
 */
function newestFirst(a: Notification, b: Notification): number {
  return b.createdAt.getTime() - a.createdAt.getTime() || b.id.value.localeCompare(a.id.value);
}

/** In-memory `NotificationRepository` keyed by notice id. */
export class InMemoryNotificationRepository implements NotificationRepository {
  private readonly storage = new Map<string, Notification>();

  async saveMany(notifications: readonly Notification[]): Promise<void> {
    for (const notification of notifications) this.storage.set(notification.id.value, notification);
  }

  async listForUser(userId: UserId, options: NotificationListOptions): Promise<Notification[]> {
    const after = options.after;
    return [...this.storage.values()]
      .filter((notification) => notification.userId.equals(userId))
      .filter((notification) => !options.unreadOnly || notification.isUnread())
      .filter(
        (notification) =>
          after === undefined ||
          notification.createdAt.getTime() < after.createdAt.getTime() ||
          (notification.createdAt.getTime() === after.createdAt.getTime() && notification.id.value < after.id),
      )
      .toSorted(newestFirst)
      .slice(0, options.limit);
  }

  async countUnread(userId: UserId): Promise<number> {
    return [...this.storage.values()].filter((notification) => notification.userId.equals(userId) && notification.isUnread())
      .length;
  }

  async markRead(userId: UserId, ids: readonly NotificationId[], at: Date): Promise<number> {
    return this.markWhere((notification) => ids.some((id) => id.equals(notification.id)) && notification.userId.equals(userId), at);
  }

  async markAllRead(userId: UserId, at: Date): Promise<number> {
    return this.markWhere((notification) => notification.userId.equals(userId), at);
  }

  /** @returns Every stored notice, for assertions. */
  all(): Notification[] {
    return [...this.storage.values()];
  }

  private markWhere(select: (notification: Notification) => boolean, at: Date): number {
    let changed = 0;
    for (const notification of this.storage.values()) {
      if (!notification.isUnread() || !select(notification)) continue;
      this.storage.set(
        notification.id.value,
        Notification.create({
          id: notification.id,
          userId: notification.userId,
          kind: notification.kind,
          projectId: notification.projectId,
          subjectType: notification.subjectType,
          subjectId: notification.subjectId,
          text: notification.text,
          createdAt: notification.createdAt,
          readAt: at,
        }),
      );
      changed += 1;
    }
    return changed;
  }
}
