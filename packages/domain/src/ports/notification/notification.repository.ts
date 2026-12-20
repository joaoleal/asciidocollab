import { Notification } from '../../entities/notification';
import { NotificationId } from '../../value-objects/ids/notification-id';
import { UserId } from '../../value-objects/ids/user-id';

/** Where a page of notices starts: just after this notice, newest first. */
export interface NotificationCursor {
  /** Creation time of the last notice of the previous page. */
  readonly createdAt: Date;
  /** Its id, which orders notices created in the same millisecond. */
  readonly id: string;
}

/** How to page through one person's notices. */
export interface NotificationListOptions {
  /** Only notices not yet read. */
  readonly unreadOnly: boolean;
  /** At most this many. */
  readonly limit: number;
  /** Continue after this notice; omitted for the first page. */
  readonly after?: NotificationCursor;
}

/** Persistence for the notification centre. Every read and write is scoped to one person. */
export interface NotificationRepository {
  /**
   * Stores new notices.
   *
   * @param notifications - The notices, for any number of people.
   * @returns Resolves once all are stored.
   * @throws {Error} Only on a storage failure.
   */
  saveMany(notifications: readonly Notification[]): Promise<void>;

  /**
   * Lists one person's notices, newest first.
   *
   * @param userId - The person whose centre is shown.
   * @param options - Unread only, page size and where to continue.
   * @returns Up to `limit` notices.
   * @throws {Error} Only on a storage failure.
   */
  listForUser(userId: UserId, options: NotificationListOptions): Promise<Notification[]>;

  /**
   * Counts one person's unread notices, for the badge in the header.
   *
   * @param userId - The person whose badge is shown.
   * @returns How many are unread.
   * @throws {Error} Only on a storage failure.
   */
  countUnread(userId: UserId): Promise<number>;

  /**
   * Marks some of one person's notices read; notices of anyone else, or already read, are left alone.
   *
   * @param userId - The person reading.
   * @param ids - The notices read.
   * @param at - When.
   * @returns How many notices changed.
   * @throws {Error} Only on a storage failure.
   */
  markRead(userId: UserId, ids: readonly NotificationId[], at: Date): Promise<number>;

  /**
   * Marks all of one person's unread notices read.
   *
   * @param userId - The person reading.
   * @param at - When.
   * @returns How many notices changed.
   * @throws {Error} Only on a storage failure.
   */
  markAllRead(userId: UserId, at: Date): Promise<number>;
}
