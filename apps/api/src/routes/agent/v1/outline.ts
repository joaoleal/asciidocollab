import type { FastifyInstance } from 'fastify';
import { FileNodeId, ProjectId } from '@asciidocollab/domain';
import {
  PROBLEM_RESPONSES,
  UNTRUSTED_TEXT_SCHEMA,
  UUID,
  agentReadRequest,
  markUntrusted,
  notModified,
  problemResponse,
  sendAgentError,
} from './agent-http';

/** JSON schema of a line span. */
const LINES_SCHEMA = {
  type: 'object',
  required: ['from', 'to'],
  properties: { from: { type: 'integer' }, to: { type: 'integer' } },
} as const;

/**
 * A text file's sections with ids and line ranges, at the file's current version.
 *
 * @param app - The agent scope the route joins.
 */
export async function agentOutlineRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { projectId: string; fileId: string } }>(
    '/projects/:projectId/files/:fileId/outline',
    {
      schema: {
        summary: 'List a text file’s sections with ids and line ranges',
        description: 'Only the file’s own headings: includes are not followed. `ETag` is the file version.',
        params: { type: 'object', required: ['projectId', 'fileId'], properties: { projectId: UUID, fileId: UUID } },
        response: {
          200: {
            type: 'object',
            required: ['id', 'path', 'version', 'sections'],
            properties: {
              id: UUID,
              path: { type: 'string' },
              version: { type: 'integer' },
              sections: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['id', 'level', 'title', 'lines'],
                  properties: {
                    id: { type: ['string', 'null'] },
                    level: { type: 'integer', minimum: 0, maximum: 5 },
                    title: UNTRUSTED_TEXT_SCHEMA,
                    lines: LINES_SCHEMA,
                  },
                },
              },
            },
          },
          304: { description: 'The agent already holds this version.', type: 'null' },
          ...PROBLEM_RESPONSES,
          503: problemResponse('The live document cannot be read right now; retry shortly.'),
        },
      },
    },
    async (request, reply) => {
      const result = await request.server.agent.outline.execute(
        agentReadRequest(request),
        ProjectId.create(request.params.projectId),
        FileNodeId.create(request.params.fileId),
      );
      if (!result.success) return sendAgentError(reply, result.error);
      const outline = result.value;
      const etag = `"${outline.version}"`;
      markUntrusted(reply).header('etag', etag).header('cache-control', 'no-store');
      if (notModified(request, etag)) return reply.status(304).send();
      return reply.send({
        id: outline.id.value,
        path: outline.path,
        version: outline.version,
        sections: outline.sections.map((section) => ({
          id: section.id,
          level: section.level,
          title: section.title,
          lines: section.lines,
        })),
      });
    },
  );
}
