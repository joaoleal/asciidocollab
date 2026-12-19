import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ProjectId, UserId, type GitOperation } from '@asciidocollab/domain';
import { getAuthenticatedUserId } from '../../../plugins/require-auth';
import { requireProjectMembership } from '../../../lib/git-write-lock';
import { sendGitErrorResponse } from '../../../lib/git-error-response';
import { enqueueGitOperation } from '../../../lib/git-enqueue';

/**
 * How recently a `FETCH` must have succeeded for "Check for updates" to answer with it instead of
 * fetching again: a few seconds, about how long a fetch takes, so a click right after the background
 * refresh does not repeat it.
 */
export const RECENT_FETCH_REUSE_MS = 5000;

/**
 * Finds a `FETCH` the caller can follow instead of queueing a new one: the project's active `FETCH`,
 * or one that succeeded within {@link RECENT_FETCH_REUSE_MS}.
 */
async function findReusableFetch(request: FastifyRequest, projectId: ProjectId): Promise<GitOperation | null> {
  const active = await request.server.repos.gitOperation.findActiveOperation(projectId);
  if (active !== null) return active.kind === 'FETCH' ? active : null;
  const recent = await request.server.repos.gitOperation.findMostRecentByKind(projectId, 'FETCH');
  if (recent === null || recent.state !== 'SUCCEEDED' || recent.finishedAt === null) return null;
  return Date.now() - recent.finishedAt.getTime() < RECENT_FETCH_REUSE_MS ? recent : null;
}

/**
 * Registers `POST /projects/:projectId/git/fetch` — a member's on-demand "check for updates": queues
 * the same refs-only `FETCH` `GitOperation` the git worker's background scheduler enqueues every
 * cycle, so a teammate's push surfaces as "behind by N — pull available" now instead of on the next
 * background sweep. ASYNCHRONOUS like push/pull: it only enqueues and answers `202` with the
 * operation to poll through `GET /projects/:projectId/git/operations/:opId`.
 *
 * Any project member (viewer tier and up) may ask: a fetch downloads no file content and changes
 * nothing in the working tree — it only advances the remote-tracking ref and the stored sync status,
 * which every member can already read. The project must have a connected repository (`404
 * repository_not_connected` otherwise), checked before the enqueue so a non-git project never gets
 * an operation that can only fail.
 *
 * Coalesced, so however many members (or tabs) ask at once the remote is fetched once: asking while a
 * `FETCH` is already queued or running — a background refresh or another member's check — answers
 * `202` with THAT operation to poll, and asking within {@link RECENT_FETCH_REUSE_MS} of a `FETCH` that
 * succeeded answers with that finished one, since the remote state it left is still current. Only an
 * operation of another kind (a pull, a push, a conflict awaiting resolution) answers `409
 * git_operation_in_progress`. The shared git rate limit bounds how often a member can ask at all.
 *
 * @param app - The Fastify instance the endpoint is registered on.
 */
export async function gitFetchRoutes(app: FastifyInstance): Promise<void> {
  app.post<{ Params: { projectId: string }; Body: Record<string, never> }>(
    '/api/projects/:projectId/git/fetch',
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

      const repository = await request.server.repos.gitRepository.findByProjectId(projectId);
      if (repository === null) {
        return sendGitErrorResponse(reply, 'RepositoryNotConnectedError');
      }

      const reusable = await findReusableFetch(request, projectId);
      if (reusable !== null) {
        return reply.status(202).send({ operationId: reusable.id.value, projectId: projectId.value });
      }

      const enqueued = await enqueueGitOperation(request, {
        projectId,
        kind: 'FETCH',
        triggeredByUserId: actorId,
      });
      if (!enqueued.success) {
        // Lost a race with another check (or the background refresh) queueing first: follow it.
        const raced = await findReusableFetch(request, projectId);
        if (raced !== null) {
          return reply.status(202).send({ operationId: raced.id.value, projectId: projectId.value });
        }
        return sendGitErrorResponse(reply, enqueued.error.name);
      }

      return reply.status(202).send({
        operationId: enqueued.value.id.value,
        projectId: projectId.value,
      });
    },
  );
}
