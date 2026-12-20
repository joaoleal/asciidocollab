/** Notification centre API client: the signed-in person's notices and their read marks. */
import type { MarkNotificationsReadInput, NotificationPageDto } from '@asciidocollab/shared';
import { apiRequest } from '@/lib/api/transport';

/** Calls behind the header's notification centre. */
export const notificationsApi = {
  /**
   * Reads one page of the person's notices, newest first, with the unread count.
   *
   * @param cursor - Where the previous page ended, or null for the newest.
   * @returns The page.
   */
  async list(cursor: string | null): Promise<NotificationPageDto> {
    const parameters = new URLSearchParams();
    if (cursor !== null) parameters.set('cursor', cursor);
    return apiRequest(`/auth/me/notifications?${parameters.toString()}`);
  },

  /**
   * Marks some notices read, or all of them.
   *
   * @param input - The notices' ids, or `{ all: true }`.
   * @returns How many changed and how many remain unread.
   */
  async markRead(input: MarkNotificationsReadInput): Promise<{ marked: number; unreadCount: number }> {
    return apiRequest('/auth/me/notifications/read', { method: 'POST', body: JSON.stringify(input) });
  },
};
