import type { FastifyInstance } from 'fastify';
import { AgentGrantId, FileNodeId, ProjectId, UserId } from '@asciidocollab/domain';
import type { ReviewQueueItem } from '@asciidocollab/domain';
import type { ReviewQueueCountDto, ReviewQueueEntryDto, ReviewQueuePageDto } from '@asciidocollab/shared';
import { getAuthenticatedUserId } from '../../plugins/require-auth';
import { sendPolicyFailure } from './agent-policy';

const PAGE_DEFAULT = 50;
const PAGE_MAX = 100;
const UUID = { type: 'string', format: 'uuid' } as const;
const PROJECT_PARAMETERS = { type: 'object', required: ['projectId'], properties: { projectId: UUID } } as const;

/**
 * Maps a queue item to the entry the review panel renders.
 *
 * @param item - A pending action with the names of its agent and the member it acts for.
 * @returns The wire entry.
 */
function entryOf(item: ReviewQueueItem): ReviewQueueEntryDto {
  const { action } = item;
  return {
    kind: 'pending-action',
    pendingAction: {
      id: action.id.value,
      projectId: action.projectId.value,
      kind: action.kind,
      state: action.state,
      summary: action.effects[0] ?? '',
      effects: [...action.effects],
      agent: { displayName: item.agentName, kind: 'agent' },
      actsFor: item.userName,
      decidedBy: null,
      failureReason: action.failureReason,
      createdAt: action.createdAt.toISOString(),
      expiresAt: action.expiresAt.toISOString(),
    },
  };
}

/**
 * Registers the review queue routes: what waits for a person's decision in a project (agents' pending
 * actions now, their suggestions once they can propose them), paged and filtered by agent and file, and
 * its count for the review panel and the project header. Every member reads them; both are read-only
 * and bounded, so they carry no rate limit of their own.
 *
 * @param app - The verified-session scope the routes join.
 */
export async function reviewQueueRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { projectId: string }; Querystring: { agent?: string; file?: string; cursor?: string; limit?: number } }>(
    '/projects/:projectId/review-queue',
    {
      schema: {
        params: PROJECT_PARAMETERS,
        querystring: {
          type: 'object',
          properties: { agent: UUID, file: UUID, cursor: UUID, limit: { type: 'integer', minimum: 1, maximum: PAGE_MAX } },
        },
      },
    },
    async (request, reply) => {
      const { agent, file, cursor, limit } = request.query;
      const result = await request.server.agent.getReviewQueue.execute({
        actorId: UserId.create(getAuthenticatedUserId(request)),
        projectId: ProjectId.create(request.params.projectId),
        grantId: agent === undefined ? null : AgentGrantId.create(agent),
        fileNodeId: file === undefined ? null : FileNodeId.create(file),
        after: cursor ?? null,
        limit: limit ?? PAGE_DEFAULT,
      });
      if (!result.success) return sendPolicyFailure(reply, result.error);
      const body: ReviewQueuePageDto = {
        entries: result.value.items.map((item) => entryOf(item)),
        total: result.value.total,
        nextCursor: result.value.next,
      };
      return reply.header('cache-control', 'no-store').send(body);
    },
  );

  app.get<{ Params: { projectId: string } }>(
    '/projects/:projectId/review-queue/count',
    { schema: { params: PROJECT_PARAMETERS } },
    async (request, reply) => {
      const result = await request.server.agent.countReviewQueue.execute({
        actorId: UserId.create(getAuthenticatedUserId(request)),
        projectId: ProjectId.create(request.params.projectId),
      });
      if (!result.success) return sendPolicyFailure(reply, result.error);
      const body: ReviewQueueCountDto = { ...result.value };
      return reply.header('cache-control', 'no-store').send(body);
    },
  );
}
