import type { FastifyInstance, FastifyReply } from 'fastify';
import { FileNodeId, FileNodeNotFoundError, ProjectId, UserId } from '@asciidocollab/domain';
import type { AgentChangesDto } from '@asciidocollab/shared';
import { getAuthenticatedUserId } from '../../plugins/require-auth';
import { sendPolicyFailure } from './agent-policy';

const UUID = { type: 'string', format: 'uuid' } as const;

/**
 * Registers the route that tells the editor which text of a file agents changed directly. Every member of
 * the project may see it; it reads a bounded number of records, so it has no rate limit of its own.
 *
 * @param app - The verified-session scope the route joins.
 */
export async function agentChangeRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { projectId: string; fileId: string } }>(
    '/projects/:projectId/files/:fileId/agent-changes',
    { schema: { params: { type: 'object', required: ['projectId', 'fileId'], properties: { projectId: UUID, fileId: UUID } } } },
    async (request, reply): Promise<AgentChangesDto | FastifyReply> => {
      const result = await request.server.agent.listAgentChanges.execute({
        actorId: UserId.create(getAuthenticatedUserId(request)),
        projectId: ProjectId.create(request.params.projectId),
        fileNodeId: FileNodeId.create(request.params.fileId),
      });
      if (!result.success) {
        if (result.error instanceof FileNodeNotFoundError) {
          return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'File not found' } });
        }
        return sendPolicyFailure(reply, result.error);
      }
      reply.header('cache-control', 'no-store');
      return {
        changes: result.value.map(({ marker, userName }) => ({
          id: marker.id.value,
          relPos: Buffer.from(marker.anchorRelPos).toString('base64'),
          agentName: marker.agentName,
          actsFor: userName,
          appliedAt: marker.appliedAt.toISOString(),
        })),
      };
    },
  );
}
