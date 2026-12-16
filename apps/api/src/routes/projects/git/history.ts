import type { FastifyInstance } from 'fastify';
import {
  HISTORY_PAGE_SIZE_MAX,
  HistoryCursor,
  normaliseHistoryFilter,
  ProjectId,
  UserId,
} from '@asciidocollab/domain';
import { GitWorkerTransportError, type GitWorkerHistoryData } from '@asciidocollab/infrastructure';
import type { CommitDto, GitHistoryPageDto } from '@asciidocollab/shared';
import { getAuthenticatedUserId } from '../../../plugins/require-auth';
import { requireProjectMembership } from '../../../lib/git-write-lock';
import { sendGitErrorResponse, sendGitWorkerUnavailableResponse } from '../../../lib/git-error-response';

/** Maps the sync-RPC's history payload straight to the wire commits list (the same shape as `CommitDto`). */
export function toHistoryCommits(data: GitWorkerHistoryData): CommitDto[] {
  return data.commits.map((commit) => ({
    hash: commit.hash,
    message: commit.message,
    ...(commit.authorUserId === undefined ? {} : { authorUserId: commit.authorUserId }),
    authorName: commit.authorName,
    authoredAt: commit.authoredAt,
  }));
}

/**
 * Registers `GET /projects/:projectId/git/history` — a project member's read of one page of a
 * project's (or, with `?path=`, a single file's) commit history, each commit's git author already
 * resolved to a platform user where possible.
 *
 * Paging is by opaque cursor: the response's `nextCursor` (null on the last page) is sent back as
 * `?cursor=` together with the same `path`/`message`/`author`. `limit` is the page size — the
 * worker defaults it, and this route caps it at {@link HISTORY_PAGE_SIZE_MAX}. `message` and
 * `author` narrow to commits whose message, or author name/email, contains the text (literal,
 * case-insensitive). A malformed cursor or filter is refused here, before the worker is called.
 *
 * Any project member (viewer tier and up) may read history; the route gates membership itself
 * BEFORE calling the worker, since the underlying worker call performs no authorization of its own.
 *
 * @param app - The Fastify instance the endpoint is registered on.
 */
export async function gitHistoryRoutes(app: FastifyInstance): Promise<void> {
  app.get<{
    Params: { projectId: string };
    Querystring: { path?: string; limit?: string; cursor?: string; message?: string; author?: string };
  }>(
    '/api/projects/:projectId/git/history',
    {
      schema: {
        params: {
          type: 'object',
          required: ['projectId'],
          properties: { projectId: { type: 'string' } },
        },
        querystring: {
          type: 'object',
          properties: {
            path: { type: 'string' },
            limit: { type: 'string' },
            cursor: { type: 'string' },
            message: { type: 'string' },
            author: { type: 'string' },
          },
        },
      },
    },
    async (request, reply) => {
      const actorId = UserId.create(getAuthenticatedUserId(request));
      const projectId = ProjectId.create(request.params.projectId);

      const membershipCheck = await requireProjectMembership(request, actorId, projectId);
      if (!membershipCheck.success) {
        return sendGitErrorResponse(reply, membershipCheck.error.name);
      }

      const { path, limit: rawLimit, cursor, message, author } = request.query;
      let limit: number | undefined;
      if (rawLimit !== undefined) {
        limit = Number(rawLimit);
        if (!Number.isFinite(limit) || !Number.isInteger(limit) || limit < 1) {
          return reply
            .status(400)
            .send({ error: { code: 'invalid_limit', message: 'limit must be a positive integer' } });
        }
        limit = Math.min(limit, HISTORY_PAGE_SIZE_MAX);
      }

      if (cursor !== undefined && HistoryCursor.parse(cursor) === null) {
        return reply
          .status(400)
          .send({ error: { code: 'invalid_cursor', message: 'cursor must be a nextCursor this endpoint returned' } });
      }

      const messageFilter = normaliseHistoryFilter(message);
      const authorFilter = normaliseHistoryFilter(author);
      if (messageFilter === null || authorFilter === null) {
        return reply
          .status(400)
          .send({ error: { code: 'invalid_filter', message: 'the message or author filter is too long or not plain text' } });
      }

      let result;
      try {
        result = await request.server.stores.gitWorkerClient.getHistory({
          projectId: projectId.value,
          actorId: actorId.value,
          ...(path === undefined ? {} : { path }),
          ...(limit === undefined ? {} : { limit }),
          ...(cursor === undefined ? {} : { cursor }),
          ...(messageFilter === undefined ? {} : { messageFilter }),
          ...(authorFilter === undefined ? {} : { authorFilter }),
        });
      } catch (error) {
        if (error instanceof GitWorkerTransportError) {
          return sendGitWorkerUnavailableResponse(reply);
        }
        throw error;
      }

      if (!result.ok) {
        return sendGitErrorResponse(reply, result.error, result.path);
      }

      const page: GitHistoryPageDto = {
        commits: toHistoryCommits(result.data),
        nextCursor: result.data.nextCursor ?? null,
      };
      return reply.status(200).send(page);
    },
  );
}
