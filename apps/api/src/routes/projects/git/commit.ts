import type { FastifyInstance } from 'fastify';
import { ProjectId, UserId } from '@asciidocollab/domain';
import { GitWorkerTransportError } from '@asciidocollab/infrastructure';
import type { CommitDto } from '@asciidocollab/shared';
import { getAuthenticatedUserId } from '../../../plugins/require-auth';
import { requireEditorRole } from '../../../lib/git-write-lock';
import { sendGitErrorResponse, sendGitWorkerUnavailableResponse } from '../../../lib/git-error-response';

/** Body accepted by `POST /projects/:projectId/git/commit`. */
interface GitCommitBody {
  /**
   * The commit message. Deliberately unvalidated by schema (see route doc) — an empty/whitespace
   * message is left to reach the worker, which reports `EmptyCommitMessageError` (422).
   */
  message: string;
  /**
   * The only paths to commit, when the user picked some of the pending changes. Absent commits them
   * all. An empty list is refused by schema: it can only be a client bug.
   */
  paths?: string[];
}

/**
 * Registers `POST /projects/:projectId/git/commit` — commits the currently staged changes.
 * Synchronous, via the git-worker's `commitChanges` RPC, which owns the project's single-flight
 * guard the same way stage/unstage do.
 *
 * The response's `commit.authorUserId` is stamped from the authenticated actor, not resolved from
 * the worker's reply; `commit.authorName` is the display name the worker recorded as the commit's
 * author — the same actor.
 *
 * The body schema deliberately has NO `minLength` on `message`: a schema rejection would preempt the
 * worker's own `EmptyCommitMessageError` -> `422` refusal with a `400`, which would violate the
 * contract this route commits to.
 *
 * Requires EDITOR tier or above; the gate runs BEFORE the worker call, as defense-in-depth alongside
 * the worker's own editor self-gate.
 *
 * @param app - The Fastify instance the endpoint is registered on.
 */
export async function gitCommitRoutes(app: FastifyInstance): Promise<void> {
  app.post<{ Params: { projectId: string }; Body: GitCommitBody }>(
    '/api/projects/:projectId/git/commit',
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
        body: {
          type: 'object',
          required: ['message'],
          properties: {
            message: { type: 'string' },
            paths: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
          },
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
        result = await request.server.stores.gitWorkerClient.commitChanges({
          projectId: projectId.value,
          actorId: actorId.value,
          message: request.body.message,
          ...(request.body.paths === undefined ? {} : { paths: request.body.paths }),
        });
      } catch (error) {
        if (error instanceof GitWorkerTransportError) {
          return sendGitWorkerUnavailableResponse(reply);
        }
        throw error;
      }

      if (!result.ok) {
        return sendGitErrorResponse(reply, result.error, result.path, result.hookMessage);
      }

      // Nobody else's page knows the files it marks as changed were just committed.
      request.server.fileTreeEventBus.emit(projectId.value, { type: 'git-state-changed' });

      const commit: CommitDto = {
        hash: result.data.commit.hash,
        message: result.data.commit.message,
        authorUserId: actorId.value,
        authorName: result.data.commit.authorName,
        authoredAt: result.data.commit.authoredAt,
      };
      return reply.status(200).send({ commit });
    },
  );
}
