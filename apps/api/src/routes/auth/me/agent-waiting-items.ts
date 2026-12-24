import type { FastifyInstance, FastifyReply } from 'fastify';
import { AgentGrantId, AgentGrantNotFoundError, AgentItemsChangedError, PermissionDeniedError, ProjectId, UserId } from '@asciidocollab/domain';
import type { AgentWaitingItemView, DomainError } from '@asciidocollab/domain';
import { declineAllForAgentSchema } from '@asciidocollab/shared';
import type { AgentWaitingItemDto, AgentWaitingItemsDto, DeclineAllForAgentResultDto } from '@asciidocollab/shared';
import { requestContextFrom } from '../../../lib/request-context';
import { getAuthenticatedUserId } from '../../../plugins/require-auth';
import { routeRateLimit } from '../../oauth/oauth-http';
import { UUID_V4 } from '../../../lib/uuid-v4';

const UUID = { type: 'string', format: 'uuid', pattern: UUID_V4.source } as const;

/** What both routes act on. */
interface GrantParameters {
  grantId: string;
}

/**
 * Maps a waiting item to the row the dialog lists.
 *
 * @param item - A suggestion or a pending action with what a person recognises it by.
 * @returns The wire row.
 */
function waitingItemDto(item: AgentWaitingItemView): AgentWaitingItemDto {
  const updatedAt = item.updatedAt.toISOString();
  return item.kind === 'suggestion' ? { ...item, updatedAt } : { ...item, updatedAt, effects: [...item.effects] };
}

/**
 * Sends why the list could not be shown or declined.
 *
 * @param reply - Reply of the browser's request.
 * @param error - What the use case returned.
 * @returns The sent reply.
 */
function sendFailure(reply: FastifyReply, error: DomainError): FastifyReply {
  if (error instanceof PermissionDeniedError) return reply.status(403).send({ error: { code: 'FORBIDDEN', message: 'Permission denied' } });
  if (error instanceof AgentGrantNotFoundError) return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Agent not found' } });
  if (error instanceof AgentItemsChangedError) return reply.status(409).send({ error: { code: 'ITEMS_CHANGED', message: error.message } });
  return reply.status(500).send({ error: { code: 'INTERNAL_ERROR', message: 'The proposals could not be declined' } });
}

/**
 * Registers the list of everything one agent has waiting for a decision, and declining all of it. With a
 * project it serves that project's review list, where any editor or owner decides; without one it serves
 * the account page and covers the person's own agent in every project where they may decide.
 *
 * @param app - The verified-session scope the routes join.
 */
export async function agentWaitingItemsRoutes(app: FastifyInstance): Promise<void> {
  const parameters = { type: 'object', required: ['grantId'], properties: { grantId: UUID } } as const;

  app.get<{ Params: GrantParameters; Querystring: { projectId?: string } }>(
    '/auth/me/agents/:grantId/waiting',
    { schema: { params: parameters, querystring: { type: 'object', properties: { projectId: UUID } } } },
    async (request, reply): Promise<AgentWaitingItemsDto | FastifyReply> => {
      const { projectId } = request.query;
      const result = await request.server.agent.listWaitingItems.execute({
        actorId: UserId.create(getAuthenticatedUserId(request)),
        grantId: AgentGrantId.create(request.params.grantId),
        projectId: projectId === undefined ? null : ProjectId.create(projectId),
      });
      if (!result.success) return sendFailure(reply, result.error);
      const { agentName, userName, items, total } = result.value;
      reply.header('cache-control', 'no-store');
      return { agentName, userName, data: items.map((item) => waitingItemDto(item)), total };
    },
  );

  app.post<{ Params: GrantParameters; Body: unknown }>(
    '/auth/me/agents/:grantId/decline-all',
    {
      schema: { params: parameters, body: { type: 'object' } },
      config: { rateLimit: routeRateLimit(app.config.agent.browser.grantDeclineAll) },
    },
    async (request, reply): Promise<DeclineAllForAgentResultDto | FastifyReply> => {
      const parsed = declineAllForAgentSchema.safeParse(request.body);
      const ids = parsed.success ? [...parsed.data.items.map(({ id }) => id), ...(parsed.data.projectId ? [parsed.data.projectId] : [])] : [];
      if (!parsed.success || !ids.every((id) => UUID_V4.test(id))) {
        return reply.status(400).send({ error: { code: 'VALIDATION_ERROR', message: 'The list of proposals is not valid' } });
      }
      const { items, projectId } = parsed.data;
      const result = await request.server.agent.declineAllForAgent.execute({
        actorId: UserId.create(getAuthenticatedUserId(request)),
        grantId: AgentGrantId.create(request.params.grantId),
        projectId: projectId === undefined ? null : ProjectId.create(projectId),
        items: items.map(({ id, kind, updatedAt }) => ({ id, kind, updatedAt: new Date(updatedAt) })),
        context: requestContextFrom(request),
      });
      if (!result.success) return sendFailure(reply, result.error);
      const { suggestions, pendingActions } = result.value;
      return { suggestions, pendingActions };
    },
  );
}
