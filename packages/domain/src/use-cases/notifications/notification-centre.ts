import type { Notification } from '../../entities/notification';
import type { DomainError } from '../../errors/domain-error';
import type { NotificationCursor, NotificationRepository } from '../../ports/notification/notification.repository';
import type { Clock } from '../../ports/time/clock';
import type { Result } from '../../types/result';
import { NotificationId } from '../../value-objects/ids/notification-id';
import type { UserId } from '../../value-objects/ids/user-id';

/** A UUID v4, the only form a notice id takes. */
const UUID_V4 = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;

/** Separates the creation time from the id inside a page cursor. */
const CURSOR_SEPARATOR = '_';

/**
 * Writes where the next page starts: just after this notice.
 *
 * @param notice - The last notice of the page.
 * @returns The opaque cursor the centre sends back.
 */
function encodeCursor(notice: Notification): string {
  return `${notice.createdAt.toISOString()}${CURSOR_SEPARATOR}${notice.id.value}`;
}

/**
 * Reads a cursor back; one that is not ours starts from the newest notice rather than failing.
 *
 * @param cursor - What the centre sent, or null.
 * @returns The position, or undefined for the first page.
 */
function decodeCursor(cursor: string | null): NotificationCursor | undefined {
  if (cursor === null) return undefined;
  const at = cursor.lastIndexOf(CURSOR_SEPARATOR);
  const createdAt = new Date(cursor.slice(0, at));
  const id = cursor.slice(at + 1);
  if (at < 0 || Number.isNaN(createdAt.getTime()) || !UUID_V4.test(id)) return undefined;
  return { createdAt, id };
}

/** Which page of the centre to show. */
export interface ListNotificationsInput {
  /** The signed-in person; nobody reads anyone else's notices. */
  readonly userId: UserId;
  /** Only notices not yet read. */
  readonly unreadOnly: boolean;
  /** Where the previous page ended, or null for the newest. */
  readonly cursor: string | null;
  /** At most this many. */
  readonly limit: number;
}

/** One page of the centre, with the badge count. */
export interface NotificationPage {
  /** The notices, newest first. */
  readonly items: readonly Notification[];
  /** How many of the person's notices are unread, for the badge. */
  readonly unreadCount: number;
  /** Where the next page starts, or null on the last page. */
  readonly nextCursor: string | null;
}

/** Lists the signed-in person's notices for the header's notification centre. */
export class ListNotificationsUseCase {
  /**
   * @param notifications - The notification store.
   */
  constructor(private readonly notifications: Pick<NotificationRepository, 'listForUser' | 'countUnread'>) {}

  /**
   * Reads one page.
   *
   * @param input - The person, the filter and the page.
   * @returns The page, never an error.
   * @throws {Error} Only on a storage failure.
   */
  async execute(input: ListNotificationsInput): Promise<Result<NotificationPage, DomainError>> {
    const after = decodeCursor(input.cursor);
    const fetched = await this.notifications.listForUser(input.userId, {
      unreadOnly: input.unreadOnly,
      limit: input.limit + 1,
      ...(after === undefined ? {} : { after }),
    });
    const items = fetched.slice(0, input.limit);
    const last = items.at(-1);
    const nextCursor = fetched.length > input.limit && last !== undefined ? encodeCursor(last) : null;
    const unreadCount = await this.notifications.countUnread(input.userId);
    return { success: true, value: { items, unreadCount, nextCursor } };
  }
}

/** Which notices the person has read: the listed ones, or all. */
export type MarkNotificationsReadInput =
  | { readonly userId: UserId; readonly ids: readonly string[] }
  | { readonly userId: UserId; readonly all: true };

/** What marking changed, and the badge count after it. */
export interface MarkNotificationsReadOutcome {
  /** How many notices went from unread to read. */
  readonly marked: number;
  /** How many remain unread. */
  readonly unreadCount: number;
}

/**
 * Marks the signed-in person's notices read. Only the person's own notices change; an id of someone
 * else's or of no notice is skipped. Not audited: like editor preferences, it changes only what the
 * person sees in their own centre.
 */
export class MarkNotificationsReadUseCase {
  /**
   * @param notifications - The notification store.
   * @param clock - The time the notices are marked read at.
   */
  constructor(
    private readonly notifications: Pick<NotificationRepository, 'markRead' | 'markAllRead' | 'countUnread'>,
    private readonly clock: Clock,
  ) {}

  /**
   * Marks them.
   *
   * @param input - The person and the notices read, or all.
   * @returns How many changed and how many remain unread, never an error.
   * @throws {Error} Only on a storage failure.
   */
  async execute(input: MarkNotificationsReadInput): Promise<Result<MarkNotificationsReadOutcome, DomainError>> {
    const at = this.clock.now();
    const marked =
      'all' in input
        ? await this.notifications.markAllRead(input.userId, at)
        : await this.notifications.markRead(
            input.userId,
            input.ids.filter((id) => UUID_V4.test(id)).map((id) => NotificationId.create(id)),
            at,
          );
    const unreadCount = await this.notifications.countUnread(input.userId);
    return { success: true, value: { marked, unreadCount } };
  }
}
