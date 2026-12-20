import { PrismaClient } from '@prisma/client';
import type { Notification as NotificationRow, Prisma } from '@prisma/client';
import { Notification, NotificationId, ProjectId, UserId } from '@asciidocollab/domain';
import type { NotificationListOptions, NotificationRepository } from '@asciidocollab/domain';

/**
 * Rebuilds a notice from its row, through the entity's own validation.
 *
 * @param row - The stored row.
 * @returns The notice.
 */
function toDomain(row: NotificationRow): Notification {
  return Notification.create({
    id: NotificationId.create(row.id),
    userId: UserId.create(row.userId),
    kind: row.kind,
    projectId: row.projectId === null ? null : ProjectId.create(row.projectId),
    subjectType: row.subjectType,
    subjectId: row.subjectId,
    text: row.text,
    createdAt: row.createdAt,
    readAt: row.readAt,
  });
}

/** Stores the notification centre in `notifications`, every query scoped to one person. */
export class PrismaNotificationRepository implements NotificationRepository {
  /** Wraps the shared Prisma client. */
  constructor(
    /** Client for the instance database. */
    private readonly prisma: PrismaClient,
  ) {}

  /**
   * @param notifications - The notices to insert.
   * @returns Resolves once all are stored.
   * @throws {Error} Only on a storage failure.
   */
  async saveMany(notifications: readonly Notification[]): Promise<void> {
    if (notifications.length === 0) return;
    await this.prisma.notification.createMany({
      data: notifications.map((notification) => ({
        id: notification.id.value,
        userId: notification.userId.value,
        kind: notification.kind,
        projectId: notification.projectId?.value ?? null,
        subjectType: notification.subjectType,
        subjectId: notification.subjectId,
        text: notification.text,
        createdAt: notification.createdAt,
        readAt: notification.readAt,
      })),
    });
  }

  /**
   * @param userId - The person whose centre is shown.
   * @param options - Unread only, page size and where to continue.
   * @returns Up to `limit` notices, newest first.
   * @throws {Error} Only on a storage failure.
   */
  async listForUser(userId: UserId, options: NotificationListOptions): Promise<Notification[]> {
    const where: Prisma.NotificationWhereInput = { userId: userId.value };
    if (options.unreadOnly) where.readAt = null;
    if (options.after !== undefined) {
      where.OR = [
        { createdAt: { lt: options.after.createdAt } },
        { createdAt: options.after.createdAt, id: { lt: options.after.id } },
      ];
    }
    const rows = await this.prisma.notification.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: options.limit,
    });
    return rows.map((row) => toDomain(row));
  }

  /**
   * @param userId - The person whose badge is shown.
   * @returns How many of their notices are unread.
   * @throws {Error} Only on a storage failure.
   */
  async countUnread(userId: UserId): Promise<number> {
    return this.prisma.notification.count({ where: { userId: userId.value, readAt: null } });
  }

  /**
   * @param userId - The person reading.
   * @param ids - The notices read.
   * @param at - When.
   * @returns How many notices changed.
   * @throws {Error} Only on a storage failure.
   */
  async markRead(userId: UserId, ids: readonly NotificationId[], at: Date): Promise<number> {
    if (ids.length === 0) return 0;
    const result = await this.prisma.notification.updateMany({
      where: { userId: userId.value, readAt: null, id: { in: ids.map((id) => id.value) } },
      data: { readAt: at },
    });
    return result.count;
  }

  /**
   * @param userId - The person reading.
   * @param at - When.
   * @returns How many notices changed.
   * @throws {Error} Only on a storage failure.
   */
  async markAllRead(userId: UserId, at: Date): Promise<number> {
    const result = await this.prisma.notification.updateMany({
      where: { userId: userId.value, readAt: null },
      data: { readAt: at },
    });
    return result.count;
  }
}
