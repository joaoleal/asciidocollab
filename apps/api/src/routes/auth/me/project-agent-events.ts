import type { FastifyInstance } from 'fastify';
import { ProjectId, UserId } from '@asciidocollab/domain';
import type { ProjectAgentsChangeDto } from '@asciidocollab/shared';
import { browserEventStreams } from '../../../lib/browser-event-stream';
import { projectAgentsSummaryDto } from '../../../lib/project-agents-summary';
import { getAuthenticatedUserId } from '../../../plugins/require-auth';
import { routeRateLimit } from '../../oauth/oauth-http';

/**
 * Registers the one event stream a project list needs: every change to the agents or the agent policy of
 * any project the signed-in person is in, with what the project's card shows now. One connection covers
 * them all, since a browser opens only a few to one host. Membership is checked for every event, so a
 * person removed from a project hears nothing more of it and one added starts to.
 *
 * @param app - The verified-session scope the route joins.
 */
export async function projectAgentEventsRoutes(app: FastifyInstance): Promise<void> {
  const serveStream = browserEventStreams<ProjectAgentsChangeDto>(app);

  app.get(
    '/auth/me/project-agent-events',
    { config: { rateLimit: routeRateLimit(app.config.agent.browser.projectAgentEvents) } },
    async (request, reply) => {
      const actorId = UserId.create(getAuthenticatedUserId(request));
      const { agent, fileTreeEventBus } = request.server;

      return serveStream(request, reply, (send) => {
        // The projects being read, each with whether it changed again meanwhile: a busy agent costs one
        // more read, not one per request it makes, and a project's events stay in order.
        const reading = new Map<string, boolean>();
        const tell = async (projectId: string): Promise<void> => {
          if (reading.has(projectId)) {
            reading.set(projectId, true);
            return;
          }
          do {
            reading.set(projectId, false);
            try {
              const summary = await agent.summarizeMemberProjectAgents.execute({ actorId, projectId: ProjectId.create(projectId) });
              if (summary !== null) send({ projectId, agents: projectAgentsSummaryDto(summary) });
            } catch (error) {
              request.log.warn({ err: error, projectId }, "a change to a project's agents could not be read");
            }
          } while (reading.get(projectId) === true);
          reading.delete(projectId);
        };
        return fileTreeEventBus.subscribeAll((projectId, event) => {
          if (event.type === 'agents-changed' || event.type === 'agent-policy-changed') void tell(projectId);
        });
      });
    },
  );
}
