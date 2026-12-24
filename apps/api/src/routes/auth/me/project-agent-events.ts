import type { FastifyInstance } from 'fastify';
import { UserId } from '@asciidocollab/domain';
import type { ProjectAgentsChangeDto } from '@asciidocollab/shared';
import { browserEventStreams } from '../../../lib/browser-event-stream';
import { ProjectAgentsFeed } from '../../../lib/project-agents-feed';
import { refuseEmbeddedLoad } from '../../../plugins/refuse-embedded-load';
import { getAuthenticatedUserId } from '../../../plugins/require-auth';
import { routeRateLimit } from '../../oauth/oauth-http';

/** Seconds a browser refused for its number of open streams waits before asking again. */
const RETRY_AFTER_SECONDS = 30;

/**
 * Registers the one event stream a project list needs: every change to the agents or the agent policy of
 * any project the signed-in person is in, with what the project's card shows now. One connection covers
 * them all, since a browser opens only a few to one host. Membership is checked for every event, so a
 * person removed from a project hears nothing more of it and one added starts to. A person may hold a
 * limited number of streams open, each for a limited time, after which the browser connects again.
 *
 * @param app - The verified-session scope the route joins.
 */
export async function projectAgentEventsRoutes(app: FastifyInstance): Promise<void> {
  const serveStream = browserEventStreams<ProjectAgentsChangeDto>(app);
  const { perUserCap, maxAgeMs } = app.config.agent.browserStreams;
  const feed = new ProjectAgentsFeed(
    {
      bus: app.fileTreeEventBus,
      summarize: (projectId, listenerIds) => app.agent.summarizeForMembers.execute(projectId, listenerIds),
      log: app.log,
    },
    perUserCap,
  );

  app.get(
    '/auth/me/project-agent-events',
    { onRequest: refuseEmbeddedLoad, config: { rateLimit: routeRateLimit(app.config.agent.browser.projectAgentEvents) } },
    async (request, reply) => {
      const actorId = UserId.create(getAuthenticatedUserId(request));
      if (!feed.hasRoom(actorId)) {
        return reply
          .status(429)
          .header('retry-after', String(RETRY_AFTER_SECONDS))
          .send({ error: { code: 'TOO_MANY_STREAMS', message: 'Too many project lists are open at once; close one.' } });
      }
      return serveStream(request, reply, (stream) => feed.listen(actorId, stream.send), { maxAgeMs });
    },
  );
}
