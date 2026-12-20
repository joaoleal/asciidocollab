import type { FastifyInstance } from 'fastify';
import { ProjectId } from '@asciidocollab/domain';
import type { GrantedProject } from '@asciidocollab/domain';
import {
  PAGING_QUERY,
  PROBLEM_RESPONSES,
  UUID,
  agentReadRequest,
  decodeCursor,
  linkNextPage,
  sendAgentError,
} from './agent-http';

/** JSON schema of a project as an agent sees it. */
const PROJECT_SCHEMA = {
  type: 'object',
  required: ['id', 'name', 'role', 'policy', 'effective'],
  properties: {
    id: UUID,
    name: { type: 'string' },
    role: { type: 'string' },
    policy: {
      type: 'object',
      required: ['mode', 'allowDirectEdits', 'allowNewFiles', 'allowGitCommits', 'allowPushRequests', 'deleteMove'],
      properties: {
        mode: { type: 'string' },
        allowDirectEdits: { type: 'boolean' },
        allowNewFiles: { type: 'boolean' },
        allowGitCommits: { type: 'boolean' },
        allowPushRequests: { type: 'boolean' },
        deleteMove: { type: 'string' },
      },
    },
    effective: {
      type: 'object',
      required: ['capabilities'],
      properties: { capabilities: { type: 'array', items: { type: 'string' } } },
    },
  },
} as const;

/**
 * Maps a granted project to its wire shape.
 *
 * @param project - The project as the use case returned it.
 * @returns The JSON body item.
 */
function projectBody(project: GrantedProject) {
  const { policy } = project;
  return {
    id: project.id.value,
    name: project.name,
    role: project.role,
    policy: {
      mode: policy.mode,
      allowDirectEdits: policy.allowDirectEdits,
      allowNewFiles: policy.allowNewFiles,
      allowGitCommits: policy.allowGitCommits,
      allowPushRequests: policy.allowPushRequests,
      deleteMove: policy.deleteMove,
    },
    effective: { capabilities: [...project.effective] },
  };
}

/**
 * The granted projects an agent can see now, and one of them by id.
 *
 * @param app - The agent scope the routes join.
 */
export async function agentProjectsRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: { limit: number; cursor?: string } }>(
    '/projects',
    {
      schema: {
        summary: 'List the projects this grant can read now',
        querystring: { type: 'object', properties: PAGING_QUERY },
        response: {
          200: { type: 'object', required: ['items'], properties: { items: { type: 'array', items: PROJECT_SCHEMA } } },
          ...PROBLEM_RESPONSES,
        },
      },
    },
    async (request, reply) => {
      const result = await request.server.agent.listProjects.execute(agentReadRequest(request), {
        after: decodeCursor(request.query.cursor),
        limit: request.query.limit,
      });
      if (!result.success) return sendAgentError(reply, result.error);
      linkNextPage(request, reply, result.value.next);
      return reply.send({ items: result.value.items.map((project) => projectBody(project)) });
    },
  );

  app.get<{ Params: { projectId: string } }>(
    '/projects/:projectId',
    {
      schema: {
        summary: 'Show one granted project',
        params: { type: 'object', required: ['projectId'], properties: { projectId: UUID } },
        response: { 200: PROJECT_SCHEMA, ...PROBLEM_RESPONSES },
      },
    },
    async (request, reply) => {
      const result = await request.server.agent.getProject.execute(
        agentReadRequest(request),
        ProjectId.create(request.params.projectId),
      );
      if (!result.success) return sendAgentError(reply, result.error);
      return reply.send(projectBody(result.value));
    },
  );
}
