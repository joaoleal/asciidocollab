import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ProjectId, UserId, type GitOperation } from '@asciidocollab/domain';
import { GitWorkerTransportError } from '@asciidocollab/infrastructure';
import { getAuthenticatedUserId } from '../../../plugins/require-auth';
import { requireEditorRole } from '../../../lib/git-write-lock';
import { requireSettledWrites } from '../../../lib/settled-writes';
import { sendChangedSinceOperationResponse, sendGitErrorResponse } from '../../../lib/git-error-response';
import { answerLostChange, operationsBefore } from '../../../lib/lost-worker-answer';

/**
 * The operation an undo whose answer was lost took back, as the worker would have named it: the one
 * the user named, or the abandoned one waiting on a conflict, or else the newest pull or switch.
 */
async function undoneOperationId(
  request: FastifyRequest,
  projectId: ProjectId,
  named: string | undefined,
  ended: GitOperation,
): Promise<string | null> {
  if (named !== undefined) return named;
  if (ended.kind !== 'UNDO_PULL') return ended.id.value;
  const newest = await request.server.repos.gitOperation.findMostRecentByKinds(projectId, ['PULL', 'BRANCH_SWITCH']);
  return newest === null ? null : newest.id.value;
}

/**
 * Registers `POST /projects/:projectId/git/undo-pull` — undoes the project's most recent pull,
 * restoring the working tree (and the docs/live editors it reconciles into) to the pre-operation
 * state. Covers both entry states the domain use case handles: a pull still `AWAITING_CONFLICT`
 * (the user abandons resolution), and no active operation but the most recent pull `SUCCEEDED` (a
 * clean pull the user wants reverted).
 *
 * SYNCHRONOUS, like stage/unstage/commit: this route calls the git-worker's `undoPull` RPC directly
 * rather than enqueuing. The response surfaces whatever `{operationId, headCommit}` the RPC
 * returns — this route does not synthesize an id.
 *
 * An undo never costs anybody work done since: the worker refuses with `ChangedSinceOperationError`
 * unless the project is exactly as the operation left it, which is answered `409 changed_since_operation`
 * with the commits and files at stake as `details`. So that it sees everything, the route first waits for
 * the project's in-flight writes (`409 changes_not_settled` when they do not land in time). The optional
 * body `operationId` names the operation the user was offered to undo; when another one has run since,
 * that is refused the same way.
 *
 * Requires EDITOR tier or above; the gate runs BEFORE the worker call. A `409 nothing_to_undo` (no
 * awaiting pull and no retained pre-operation snapshot) is the domain's own refusal, mapped through
 * the shared error table like every other git route.
 *
 * The worker finishes an undo whether or not the API still waits, so when its answer is lost the
 * route reads what became of it (`lost-worker-answer.ts`) instead of calling the worker unavailable.
 *
 * @param app - The Fastify instance the endpoint is registered on.
 */
export async function gitUndoPullRoutes(app: FastifyInstance): Promise<void> {
  app.post<{ Params: { projectId: string }; Body: { operationId?: string } }>(
    '/api/projects/:projectId/git/undo-pull',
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
          properties: { operationId: { type: 'string', format: 'uuid' } },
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

      if (!(await requireSettledWrites(request, reply, projectId))) return reply;

      const { operationId } = request.body;
      const before = await operationsBefore(request, projectId, 'UNDO_PULL');
      let result;
      try {
        result = await request.server.stores.gitWorkerClient.undoPull({
          projectId: projectId.value,
          actorId: actorId.value,
          ...(operationId === undefined ? {} : { operationId }),
        });
      } catch (error) {
        if (error instanceof GitWorkerTransportError) {
          // The worker finishes an undo whether or not anybody still waits for it.
          return answerLostChange(request, reply, { projectId, actorId, kind: 'UNDO_PULL', before }, async (operation) =>
            reply.status(202).send({ operationId: await undoneOperationId(request, projectId, operationId, operation) }),
          );
        }
        throw error;
      }

      if (!result.ok) {
        if (result.error === 'ChangedSinceOperationError') return sendChangedSinceOperationResponse(reply, result.since);
        // The worker goes on by itself, so everybody is told when it is done.
        if (result.error === 'LandingUnfinishedError') await request.server.gitOperationWatcher.watchActive(projectId);
        return sendGitErrorResponse(reply, result.error, result.path);
      }

      request.server.fileTreeEventBus.emit(projectId.value, { type: 'tree-changed' });
      return reply.status(202).send({ operationId: result.data.operationId });
    },
  );
}
