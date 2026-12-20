import type { FastifyInstance } from 'fastify';
import { utcDay } from '@asciidocollab/domain';
import { PROBLEM_RESPONSES, UUID } from './agent-http';

/**
 * The grant the agent acts under: scopes, projects, paths, expiry, quotas and today's use. It shows the
 * caller its own grant only, so it needs no project authorization.
 *
 * @param app - The agent scope the route joins.
 */
export async function agentMeRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/me',
    {
      schema: {
        summary: 'Describe the grant this token acts under',
        response: {
          200: {
            type: 'object',
            required: ['grant', 'client'],
            properties: {
              grant: {
                type: 'object',
                required: ['id', 'scopes', 'projects', 'pathPatterns', 'expiresAt', 'quotas', 'usedToday'],
                properties: {
                  id: UUID,
                  scopes: { type: 'array', items: { type: 'string' } },
                  projects: { type: 'array', items: UUID },
                  pathPatterns: { type: 'array', items: { type: 'string' } },
                  expiresAt: { type: 'string', format: 'date-time' },
                  quotas: {
                    type: 'object',
                    required: ['editsPerDay', 'openSuggestionsPerProject', 'suggestionsPerProposal'],
                    properties: {
                      editsPerDay: { type: 'integer' },
                      openSuggestionsPerProject: { type: 'integer' },
                      suggestionsPerProposal: { type: 'integer' },
                    },
                  },
                  usedToday: {
                    type: 'object',
                    required: ['edits'],
                    properties: { edits: { type: 'integer' } },
                  },
                },
              },
              client: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } },
            },
          },
          401: PROBLEM_RESPONSES[401],
          429: PROBLEM_RESPONSES[429],
        },
      },
    },
    async (request, reply) => {
      const auth = request.agentAuth;
      if (auth === undefined) throw new Error('agent route reached without agent authentication');
      const { agent } = request.server;
      const { grant } = auth;
      const edits = await agent.usage.usedOn(grant.id, utcDay(agent.clock.now()));
      return reply.header('cache-control', 'no-store').send({
        grant: {
          id: grant.id.value,
          scopes: [...grant.scopes],
          projects: grant.liveProjectIds().map((projectId) => projectId.value),
          pathPatterns: grant.pathPatterns.map((pattern) => pattern.value),
          expiresAt: grant.expiresAt.toISOString(),
          quotas: grant.quotas,
          usedToday: { edits },
        },
        client: { name: auth.client.name },
      });
    },
  );
}
