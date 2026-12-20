import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  AgentGrantId,
  AgentGrantNotFoundError,
  AgentGrantsChangedError,
  AgentStateTransitionError,
  UserId,
} from '@asciidocollab/domain';
import type { AgentGrant, DomainError, OwnAgentGrant, OwnGrantProjectCoverage } from '@asciidocollab/domain';
import { AGENT_GRANT_STATES } from '@asciidocollab/primitives';
import { getAuthenticatedUserId } from '../../../plugins/require-auth';
import { requestContextFrom } from '../../../lib/request-context';
import { routeRateLimit } from '../../oauth/oauth-http';

const PAGE_DEFAULT = 50;
const PAGE_MAX = 200;
const UUID = { type: 'string', format: 'uuid' } as const;

/** Query of the Connected agents list. */
interface GrantListQuery {
  q?: string;
  state?: (typeof AGENT_GRANT_STATES)[number];
  policy?: string;
  cursor?: string;
  limit?: number;
}

/** Body of revoke all: every live grant as the user was shown it. */
interface RevokeAllBody {
  grants: { id: string; updatedAt: string }[];
}

/**
 * Maps a grant to the fields the section shows.
 *
 * @param grant - The grant as stored.
 * @returns Its wire shape, without the user.
 */
function grantBody(grant: AgentGrant) {
  return {
    id: grant.id.value,
    state: grant.state,
    pauseReason: grant.pauseReason,
    scopes: [...grant.scopes],
    pathPatterns: grant.pathPatterns.map((pattern) => pattern.value),
    expiresAt: grant.expiresAt.toISOString(),
    lastUsedAt: grant.lastUsedAt.toISOString(),
    allowRequestsFromEditors: grant.allowRequestsFromEditors,
    updatedAt: grant.updatedAt.toISOString(),
  };
}

/**
 * Maps a listed grant to its wire shape.
 *
 * @param item - The grant with its agent name and counts.
 * @returns The grant's fields with the agent name, project count and today's edits.
 */
function listItem(item: OwnAgentGrant) {
  return { ...grantBody(item.grant), agentName: item.agentName, projectCount: item.projectCount, editsToday: item.editsToday };
}

/**
 * Sends a grant-change failure in the browser error shape.
 *
 * @param reply - The reply to send on.
 * @param error - What the use case returned.
 * @returns The sent reply.
 */
function sendFailure(reply: FastifyReply, error: DomainError): FastifyReply {
  if (error instanceof AgentGrantNotFoundError) return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Agent not found' } });
  if (error instanceof AgentStateTransitionError) return reply.status(409).send({ error: { code: 'STATE_CONFLICT', message: error.message } });
  if (error instanceof AgentGrantsChangedError) return reply.status(409).send({ error: { code: 'GRANTS_CHANGED', message: error.message } });
  return reply.status(500).send({ error: { code: 'INTERNAL_ERROR', message: 'The agent could not be changed' } });
}

/**
 * The Connected agents section's routes: the user's grants, each grant's projects, pause, resume,
 * revoke, and revoke all against the exact list the user was shown.
 *
 * @param app - The verified-session scope the routes join.
 */
export async function ownAgentsRoutes(app: FastifyInstance): Promise<void> {
  const limits = app.config.agent.browser;
  const grantParameters = { type: 'object', required: ['grantId'], properties: { grantId: UUID } } as const;

  app.get<{ Querystring: GrantListQuery }>(
    '/auth/me/agents',
    {
      schema: {
        querystring: {
          type: 'object',
          properties: {
            q: { type: 'string', maxLength: 200 },
            state: { type: 'string', enum: [...AGENT_GRANT_STATES] },
            policy: { type: 'string', maxLength: 32 },
            cursor: UUID,
            limit: { type: 'integer', minimum: 1, maximum: PAGE_MAX },
          },
        },
      },
    },
    async (request, reply) => {
      const { query } = request;
      const page = await request.server.agent.listOwnGrants.execute({
        userId: UserId.create(getAuthenticatedUserId(request)),
        query: query.q ?? '',
        state: query.state ?? null,
        policy: query.policy ?? null,
        after: query.cursor ?? null,
        limit: query.limit ?? PAGE_DEFAULT,
      });
      return reply.header('cache-control', 'no-store').send({
        data: page.items.map((item) => listItem(item)),
        total: page.total,
        nextCursor: page.next,
      });
    },
  );

  app.get<{ Params: { grantId: string }; Querystring: { q?: string; coverage?: OwnGrantProjectCoverage; cursor?: string; limit?: number } }>(
    '/auth/me/agents/:grantId/projects',
    {
      schema: {
        params: grantParameters,
        querystring: {
          type: 'object',
          properties: {
            q: { type: 'string', maxLength: 200 },
            coverage: { type: 'string', enum: ['all', 'covered', 'removed'] },
            cursor: UUID,
            limit: { type: 'integer', minimum: 1, maximum: PAGE_MAX },
          },
        },
      },
    },
    async (request, reply) => {
      const result = await request.server.agent.listOwnGrantProjects.execute({
        userId: UserId.create(getAuthenticatedUserId(request)),
        grantId: AgentGrantId.create(request.params.grantId),
        query: request.query.q ?? '',
        coverage: request.query.coverage ?? 'all',
        after: request.query.cursor ?? null,
        limit: request.query.limit ?? PAGE_DEFAULT,
      });
      if (!result.success) return sendFailure(reply, result.error);
      return reply.header('cache-control', 'no-store').send({
        data: result.value.items.map((item) => ({
          id: item.id.value,
          name: item.name,
          removedAt: item.removedAt?.toISOString() ?? null,
        })),
        total: result.value.total,
        nextCursor: result.value.next,
      });
    },
  );

  const changes = [
    ['pause', limits.grantPause],
    ['resume', limits.grantResume],
    ['revoke', limits.grantRevoke],
  ] as const;
  for (const [action, limit] of changes) {
    app.post<{ Params: { grantId: string } }>(
      `/auth/me/agents/:grantId/${action}`,
      { schema: { params: grantParameters }, config: { rateLimit: routeRateLimit(limit) } },
      async (request, reply) => {
        const userId = UserId.create(getAuthenticatedUserId(request));
        const grantId = AgentGrantId.create(request.params.grantId);
        const context = requestContextFrom(request);
        const change = request.server.agent.changeOwnGrant;
        let result;
        if (action === 'pause') result = await change.pause(userId, grantId, context);
        else if (action === 'resume') result = await change.resume(userId, grantId, context);
        else result = await change.revoke(userId, grantId, context);
        if (!result.success) return sendFailure(reply, result.error);
        return reply.send({ data: grantBody(result.value) });
      },
    );
  }

  app.post<{ Body: RevokeAllBody }>(
    '/auth/me/agents/revoke-all',
    {
      config: { rateLimit: routeRateLimit(limits.grantRevokeAll) },
      schema: {
        body: {
          type: 'object',
          required: ['grants'],
          additionalProperties: false,
          properties: {
            grants: {
              type: 'array',
              maxItems: 10_000,
              items: {
                type: 'object',
                required: ['id', 'updatedAt'],
                additionalProperties: false,
                properties: { id: UUID, updatedAt: { type: 'string', format: 'date-time' } },
              },
            },
          },
        },
      },
    },
    async (request, reply) => {
      const result = await request.server.agent.changeOwnGrant.revokeAll(
        UserId.create(getAuthenticatedUserId(request)),
        request.body.grants.map((grant) => ({ id: grant.id, updatedAt: new Date(grant.updatedAt) })),
        requestContextFrom(request),
      );
      if (!result.success) return sendFailure(reply, result.error);
      return reply.send({ data: { revoked: result.value.length } });
    },
  );
}
