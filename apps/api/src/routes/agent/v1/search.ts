import type { FastifyInstance } from 'fastify';
import { AGENT_SEARCH_MAX_RESULTS, ProjectId } from '@asciidocollab/domain';
import { PROBLEM_RESPONSES, UNTRUSTED_TEXT_SCHEMA, UUID, agentReadRequest, markUntrusted, problemResponse, sendAgentError } from './agent-http';

/** Longest search text or pattern an agent may send. */
const MAX_QUERY_LENGTH = 500;

/** Query parameters of a search. */
interface SearchQuerystring {
  q: string;
  mode: 'literal' | 'regex';
  caseSensitive: boolean;
  wholeWord: boolean;
}

/**
 * Searches a project's text within the grant's path patterns.
 *
 * @param app - The agent scope the route joins.
 */
export async function agentSearchRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { projectId: string }; Querystring: SearchQuerystring }>(
    '/projects/:projectId/search',
    {
      config: { agentFamily: 'search' },
      schema: {
        summary: 'Search the project’s text within the grant’s paths',
        description: `At most ${AGENT_SEARCH_MAX_RESULTS} matches; files outside the path patterns are never read and includes are not followed.`,
        params: { type: 'object', required: ['projectId'], properties: { projectId: UUID } },
        querystring: {
          type: 'object',
          required: ['q'],
          properties: {
            q: { type: 'string', minLength: 1, maxLength: MAX_QUERY_LENGTH },
            mode: { type: 'string', enum: ['literal', 'regex'], default: 'literal' },
            caseSensitive: { type: 'boolean', default: false },
            wholeWord: { type: 'boolean', default: false },
          },
        },
        response: {
          200: {
            type: 'object',
            required: ['files', 'totalMatches', 'capped'],
            properties: {
              files: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['fileId', 'path', 'matchCount', 'matches'],
                  properties: {
                    fileId: UUID,
                    path: { type: 'string' },
                    matchCount: { type: 'integer' },
                    matches: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['line', 'column', 'lineText', 'match'],
                        properties: {
                          line: { type: 'integer' },
                          column: { type: 'integer' },
                          lineText: UNTRUSTED_TEXT_SCHEMA,
                          match: UNTRUSTED_TEXT_SCHEMA,
                        },
                      },
                    },
                  },
                },
              },
              totalMatches: { type: 'integer' },
              capped: { type: 'boolean' },
            },
          },
          ...PROBLEM_RESPONSES,
          400: problemResponse('The pattern is not a valid regular expression.'),
        },
      },
    },
    async (request, reply) => {
      const { q, mode, caseSensitive, wholeWord } = request.query;
      const result = await request.server.agent.search.execute(
        agentReadRequest(request),
        ProjectId.create(request.params.projectId),
        { text: q, mode, caseSensitive, wholeWord },
      );
      if (!result.success) return sendAgentError(reply, result.error);
      markUntrusted(reply).header('cache-control', 'no-store');
      return reply.send({
        files: result.value.files.map((file) => ({
          fileId: file.fileNodeId.value,
          path: file.path,
          matchCount: file.matchCount,
          matches: file.matches,
        })),
        totalMatches: result.value.totalMatches,
        capped: result.value.capped,
      });
    },
  );
}
