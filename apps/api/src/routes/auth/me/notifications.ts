import type { FastifyInstance } from 'fastify';
import { UserId } from '@asciidocollab/domain';
import type { Notification } from '@asciidocollab/domain';
import { markNotificationsReadSchema } from '@asciidocollab/shared';
import type { NotificationDto, NotificationPageDto } from '@asciidocollab/shared';
import { getAuthenticatedUserId } from '../../../plugins/require-auth';

const PAGE_DEFAULT = 20;
const PAGE_MAX = 100;

/**
 * Maps a stored notice to the centre's row.
 *
 * @param notice - The notice as stored.
 * @returns Its wire shape; the text stays plain text.
 */
function notificationDto(notice: Notification): NotificationDto {
  return {
    id: notice.id.value,
    kind: notice.kind,
    text: notice.text,
    subjectType: notice.subjectType,
    subjectId: notice.subjectId,
    projectId: notice.projectId === null ? null : notice.projectId.value,
    createdAt: notice.createdAt.toISOString(),
    readAt: notice.readAt === null ? null : notice.readAt.toISOString(),
  };
}

/**
 * Registers the notification centre's routes: the signed-in person's notices, newest first with the
 * unread count, and marking some or all of them read. Marking read has no rate limit: it is
 * authenticated, cheap, and bounded to one page of the person's own rows.
 *
 * @param app - The verified-session scope the routes join.
 */
export async function notificationRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: { unread?: boolean; cursor?: string; limit?: number } }>(
    '/auth/me/notifications',
    {
      schema: {
        querystring: {
          type: 'object',
          properties: {
            unread: { type: 'boolean' },
            cursor: { type: 'string', maxLength: 100 },
            limit: { type: 'integer', minimum: 1, maximum: PAGE_MAX },
          },
        },
      },
    },
    async (request, reply) => {
      const result = await request.server.agent.listNotifications.execute({
        userId: UserId.create(getAuthenticatedUserId(request)),
        unreadOnly: request.query.unread ?? false,
        cursor: request.query.cursor ?? null,
        limit: request.query.limit ?? PAGE_DEFAULT,
      });
      if (!result.success) {
        return reply.status(500).send({ error: { code: 'INTERNAL_ERROR', message: 'The notifications could not be read' } });
      }
      const page: NotificationPageDto = {
        notifications: result.value.items.map((notice) => notificationDto(notice)),
        unreadCount: result.value.unreadCount,
        nextCursor: result.value.nextCursor,
      };
      return reply.header('cache-control', 'no-store').send(page);
    },
  );

  app.post<{ Body: unknown }>('/auth/me/notifications/read', { schema: { body: { type: 'object' } } }, async (request, reply) => {
    const parsed = markNotificationsReadSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: { code: 'VALIDATION_ERROR', message: 'Name the notifications read, or all' } });
    }
    const userId = UserId.create(getAuthenticatedUserId(request));
    const result = await request.server.agent.markNotificationsRead.execute(
      'ids' in parsed.data ? { userId, ids: parsed.data.ids } : { userId, all: true },
    );
    if (!result.success) {
      return reply.status(500).send({ error: { code: 'INTERNAL_ERROR', message: 'The notifications could not be marked read' } });
    }
    return reply.send(result.value);
  });
}
