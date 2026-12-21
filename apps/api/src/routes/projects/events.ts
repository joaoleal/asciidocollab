import type { FastifyInstance } from 'fastify';
import {
  UserId,
  ProjectId,
} from '@asciidocollab/domain';
import { getAuthenticatedUserId } from '../../plugins/require-auth';
import type { ProjectEventDto } from '@asciidocollab/shared';
import { browserEventStreams } from '../../lib/browser-event-stream';

/** Registers the SSE endpoint for file tree events. */
export async function eventsRoutes(app: FastifyInstance): Promise<void> {
  // Every ProjectEventDto union member is sent verbatim; the client discriminates on `type`.
  const serveStream = browserEventStreams<ProjectEventDto>(app);

  app.get<{ Params: { projectId: string } }>(
    '/projects/:projectId/events',
    { schema: { params: { type: 'object', required: ['projectId'], properties: { projectId: { type: 'string', format: 'uuid' } } } } },
    async (request, reply) => {
      const actorId = UserId.create(getAuthenticatedUserId(request));
      const projectId = ProjectId.create(request.params.projectId);

      const member = await request.server.repos.projectMember.findByCompositeKey(projectId, actorId);
      if (!member) {
        return reply.status(403).send({ error: { code: 'FORBIDDEN', message: 'Not a project member' } });
      }

      return serveStream(request, reply, (send) => {
        const unsubscribe = request.server.fileTreeEventBus.subscribe(projectId.value, send);
        void request.server.gitOperationWatcher.watchActive(projectId);
        return unsubscribe;
      });
    },
  );
}
