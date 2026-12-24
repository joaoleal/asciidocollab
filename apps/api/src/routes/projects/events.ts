import type { FastifyInstance } from 'fastify';
import {
  UserId,
  ProjectId,
} from '@asciidocollab/domain';
import { getAuthenticatedUserId } from '../../plugins/require-auth';
import { toBrowserEvent } from '../../plugins/project-event-publisher';
import type { ProjectEventDto } from '@asciidocollab/shared';
import { browserEventStreams } from '../../lib/browser-event-stream';

/**
 * Registers a project's browser event stream, for its members. A membership is checked again with every
 * keepalive and whenever the project's members change, so a removed member's stream ends; what is published
 * from that check on, the members change itself included, waits for a check that confirms the membership, so
 * a removed member hears none of it and the others hear it in order.
 *
 * @param app - The verified-session scope the route joins.
 */
export async function eventsRoutes(app: FastifyInstance): Promise<void> {
  // Every ProjectEventDto union member is sent; the client discriminates on `type`.
  const serveStream = browserEventStreams<ProjectEventDto>(app);

  app.get<{ Params: { projectId: string } }>(
    '/projects/:projectId/events',
    { schema: { params: { type: 'object', required: ['projectId'], properties: { projectId: { type: 'string', format: 'uuid' } } } } },
    async (request, reply) => {
      const actorId = UserId.create(getAuthenticatedUserId(request));
      const projectId = ProjectId.create(request.params.projectId);
      const { repos, fileTreeEventBus, gitOperationWatcher } = request.server;
      const isMember = async (): Promise<boolean> => (await repos.projectMember.findByCompositeKey(projectId, actorId)) !== null;

      if (!(await isMember())) {
        return reply.status(403).send({ error: { code: 'FORBIDDEN', message: 'Not a project member' } });
      }

      return serveStream(
        request,
        reply,
        (stream) => {
          const unsubscribe = fileTreeEventBus.subscribe(projectId.value, (event) => {
            // Asked first, so this event and every later one wait for the answer.
            if (event.type === 'members-changed') stream.recheck();
            stream.send(toBrowserEvent(event));
          });
          void gitOperationWatcher.watchActive(projectId);
          return unsubscribe;
        },
        { mayListen: isMember },
      );
    },
  );
}
