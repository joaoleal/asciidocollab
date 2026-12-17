import type { FastifyInstance } from 'fastify';
import { ProjectId, UserId } from '@asciidocollab/domain';
import { GitWorkerTransportError } from '@asciidocollab/infrastructure';
import type { GitReattachResultDto } from '@asciidocollab/shared';
import { getAuthenticatedUserId } from '../../../plugins/require-auth';
import { requireEditorRole } from '../../../lib/git-write-lock';
import { sendGitErrorResponse, sendGitWorkerUnavailableResponse } from '../../../lib/git-error-response';

/**
 * Registers `POST /projects/:projectId/git/reattach` — the one-click repair for a connected project
 * whose git working tree is missing (its status answers `409 needs_reattach`): a connection made
 * before connecting attached the project's files to the remote, or lost worker storage.
 *
 * SYNCHRONOUS, routed through the git-worker's internal `reattach` RPC: the worker decrypts the
 * stored credential (the API never sees it) and attaches a working tree to the connected remote on
 * the branch the repository row records, leaving every project file as it is. A project whose
 * working tree is present is left alone (`reattached: false`), so a repeated click is harmless.
 *
 * EDITOR-gated, like the other actions that reach the remote under the stored credential; the
 * worker's use case gates the same tier again.
 *
 * @param app - The Fastify instance the endpoint is registered on.
 */
export async function gitReattachRoutes(app: FastifyInstance): Promise<void> {
  app.post<{ Params: { projectId: string } }>(
    '/api/projects/:projectId/git/reattach',
    {
      config: {
        rateLimit: {
          max: app.config.git.rateLimitMax,
          timeWindow: app.config.git.rateLimitWindow,
        },
      },
      schema: {
        params: {
          type: 'object',
          required: ['projectId'],
          properties: { projectId: { type: 'string' } },
        },
      },
    },
    async (request, reply) => {
      const actorId = UserId.create(getAuthenticatedUserId(request));
      const projectId = ProjectId.create(request.params.projectId);

      const editorCheck = await requireEditorRole(request, actorId, projectId);
      if (!editorCheck.success) {
        return sendGitErrorResponse(reply, editorCheck.error.name);
      }

      let result;
      try {
        result = await request.server.stores.gitWorkerClient.reattach({
          projectId: projectId.value,
          actorId: actorId.value,
        });
      } catch (error) {
        if (error instanceof GitWorkerTransportError) {
          return sendGitWorkerUnavailableResponse(reply);
        }
        throw error;
      }

      if (!result.ok) {
        return sendGitErrorResponse(reply, result.error);
      }

      const body: GitReattachResultDto = { reattached: result.data.reattached, branch: result.data.branch };
      return reply.status(200).send(body);
    },
  );
}
