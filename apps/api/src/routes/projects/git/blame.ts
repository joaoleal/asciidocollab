import type { FastifyInstance } from 'fastify';
import { ProjectId, UserId, toRepositoryRelativePath } from '@asciidocollab/domain';
import { GitWorkerTransportError, type GitWorkerBlameData } from '@asciidocollab/infrastructure';
import type { BlameDto } from '@asciidocollab/shared';
import { getAuthenticatedUserId } from '../../../plugins/require-auth';
import { requireProjectMembership } from '../../../lib/git-write-lock';
import { sendGitErrorResponse, sendGitWorkerUnavailableResponse } from '../../../lib/git-error-response';

/** Maps the sync-RPC's blame payload straight to the wire `BlameDto` (same shape). */
export function toBlameDto(data: GitWorkerBlameData): BlameDto {
  return {
    lines: data.lines.map((line) => ({
      lineNumber: line.lineNumber,
      hash: line.hash,
      // `message` is a required string on BlameLineDto, but it arrives over the wire from the
      // git-worker: a producer that omitted the field (undefined at runtime, despite the `string`
      // type) would otherwise silently emit a DTO that violates its own contract. Default to ''.
      message: line.message ?? '',
      // Same guard as `message`: a producer predating the field would otherwise emit `undefined`.
      authorName: line.authorName ?? '',
      ...(line.authorUserId === undefined ? {} : { authorUserId: line.authorUserId }),
      authoredAt: line.authoredAt,
      content: line.content,
    })),
  };
}

/**
 * Registers `GET /projects/:projectId/git/blame` — a project member's read of a single file's
 * per-line authorship (`?path=`, required), optionally as of a given commit (`?ref=`), each line's
 * git author already resolved to a platform user where possible and always carrying the author
 * name git recorded.
 *
 * `path` may arrive in the file tree's leading-slash form (`/guide.adoc`) — the editor keys blame on
 * the open file's own tree path — or already repository-relative; it is canonicalised to the
 * repository-relative form git needs, and a path that climbs out of the repository is refused with
 * `400 invalid_path` before the worker is called.
 *
 * Any project member (viewer tier and up) may read blame; the route gates membership itself BEFORE
 * calling the worker, since the underlying worker call performs no authorization of its own.
 *
 * @param app - The Fastify instance the endpoint is registered on.
 */
export async function gitBlameRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { projectId: string }; Querystring: { path?: string; ref?: string } }>(
    '/api/projects/:projectId/git/blame',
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
            ref: { type: 'string' },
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

      const { path: rawPath, ref } = request.query;
      if (!rawPath) {
        return reply.status(400).send({ error: { code: 'missing_path', message: 'A file path is required' } });
      }
      const path = toRepositoryRelativePath(rawPath);
      if (path === null) {
        return reply
          .status(400)
          .send({ error: { code: 'invalid_path', message: 'The file path must name a file inside the repository' } });
      }

      let result;
      try {
        result = await request.server.stores.gitWorkerClient.getBlame({
          projectId: projectId.value,
          actorId: actorId.value,
          path,
          ...(ref === undefined ? {} : { ref }),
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

      return reply.status(200).send(toBlameDto(result.data));
    },
  );
}
