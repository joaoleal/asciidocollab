import type { FastifyInstance } from 'fastify';
import { AgentGrantId, AgentGrantNotFoundError, ProjectId, UserId } from '@asciidocollab/domain';
import type { ActiveProjectAgentRow, ProjectAgentRow } from '@asciidocollab/domain';
import { AGENT_GRANT_STATES } from '@asciidocollab/primitives';
import type { AgentGrantState } from '@asciidocollab/primitives';
import type { ActiveProjectAgentDto, ActiveProjectAgentsDto, ProjectAgentDto } from '@asciidocollab/shared';
import { getAuthenticatedUserId } from '../../plugins/require-auth';
import { PAGE_CURSOR } from '../../lib/page-cursor';
import { requestContextFrom } from '../../lib/request-context';
import { routeRateLimit } from '../oauth/oauth-http';
import { sendPolicyFailure } from './agent-policy';

const PAGE_DEFAULT = 50;
const PAGE_MAX = 200;
const UUID = { type: 'string', format: 'uuid' } as const;

/**
 * Maps a listed agent to the row the section renders.
 *
 * @param row - The grant with its names and the viewer's allowed actions.
 * @returns The wire row.
 */
function agentRow(row: ProjectAgentRow): ProjectAgentDto {
  const { grant } = row;
  return {
    id: grant.id.value,
    agentName: row.agentName,
    agentClientId: grant.agentClientId.value,
    userName: row.userName,
    own: row.own,
    state: grant.state,
    pauseReason: grant.pauseReason,
    scopes: [...grant.scopes],
    pathPatterns: grant.pathPatterns.map((pattern) => pattern.value),
    expiresAt: grant.expiresAt.toISOString(),
    lastUsedAt: grant.lastUsedAt.toISOString(),
    allowedActions: [...row.allowedActions],
  };
}

/**
 * Maps an agent active now to the row the project header's list renders.
 *
 * @param row - The agent with its member, activity, files and the viewer's allowed actions.
 * @returns The wire row.
 */
export function activeAgentRow(row: ActiveProjectAgentRow): ActiveProjectAgentDto {
  return {
    grantId: row.grantId.value,
    agentName: row.agentName,
    userName: row.userName,
    own: row.own,
    state: row.state,
    activity: row.activity,
    files: row.files.map((file) => ({ fileNodeId: file.fileNodeId.value, path: file.path })),
    lastActivityAt: row.lastActivityAt?.toISOString() ?? null,
    activeUntil: row.activeUntil?.toISOString() ?? null,
    allowedActions: [...row.allowedActions],
  };
}

/**
 * Registers the routes of the agents connected to a project: every member sees the list, with actions
 * only on their own agents unless an owner; with `active=true` the list is of the agents active now, as
 * the project header shows them; an owner, or the agent's own user, disconnects one from
 * this project while its other projects stay.
 *
 * @param app - The verified-session scope the routes join.
 */
export async function projectAgentsRoutes(app: FastifyInstance): Promise<void> {
  const limits = app.config.agent.browser;

  app.get<{
    Params: { projectId: string };
    Querystring: { active?: boolean; q?: string; state?: AgentGrantState; cursor?: string; limit?: number };
  }>(
    '/projects/:projectId/agents',
    {
      schema: {
        params: { type: 'object', required: ['projectId'], properties: { projectId: UUID } },
        querystring: {
          type: 'object',
          properties: {
            active: { type: 'boolean' },
            q: { type: 'string', maxLength: 200 },
            state: { type: 'string', enum: [...AGENT_GRANT_STATES] },
            cursor: PAGE_CURSOR,
            limit: { type: 'integer', minimum: 1, maximum: PAGE_MAX },
          },
        },
      },
    },
    async (request, reply) => {
      const { query } = request;
      if (query.active === true) {
        const active = await request.server.agent.listActiveProjectAgents.execute({
          actorId: UserId.create(getAuthenticatedUserId(request)),
          projectId: ProjectId.create(request.params.projectId),
        });
        if (!active.success) return sendPolicyFailure(reply, active.error);
        const body: ActiveProjectAgentsDto = { data: active.value.items.map((row) => activeAgentRow(row)), complete: active.value.complete };
        return reply.header('cache-control', 'no-store').send(body);
      }
      const result = await request.server.agent.listProjectAgents.execute({
        actorId: UserId.create(getAuthenticatedUserId(request)),
        projectId: ProjectId.create(request.params.projectId),
        query: query.q ?? '',
        state: query.state ?? null,
        after: query.cursor ?? null,
        limit: query.limit ?? PAGE_DEFAULT,
      });
      if (!result.success) return sendPolicyFailure(reply, result.error);
      return reply.header('cache-control', 'no-store').send({
        data: result.value.items.map((row) => agentRow(row)),
        total: result.value.total,
        nextCursor: result.value.next,
      });
    },
  );

  app.delete<{ Params: { projectId: string; grantId: string } }>(
    '/projects/:projectId/agents/:grantId',
    {
      schema: { params: { type: 'object', required: ['projectId', 'grantId'], properties: { projectId: UUID, grantId: UUID } } },
      config: { rateLimit: routeRateLimit(limits.projectAgentDisconnect) },
    },
    async (request, reply) => {
      const result = await request.server.agent.disconnectProjectAgent.execute({
        actorId: UserId.create(getAuthenticatedUserId(request)),
        projectId: ProjectId.create(request.params.projectId),
        grantId: AgentGrantId.create(request.params.grantId),
        context: requestContextFrom(request),
      });
      if (!result.success) {
        if (result.error instanceof AgentGrantNotFoundError) {
          return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Agent not found' } });
        }
        return sendPolicyFailure(reply, result.error);
      }
      return reply.send({ ok: true });
    },
  );
}
