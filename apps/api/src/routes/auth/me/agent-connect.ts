import type { FastifyInstance } from 'fastify';
import type { ConnectAgentDto } from '@asciidocollab/shared';
import { refuseEmbeddedLoad } from '../../../plugins/refuse-embedded-load';
import { routeRateLimit } from '../../oauth/oauth-http';

/**
 * Registers what the page that starts a connection shows: whether agents are on, the MCP server's address and every
 * approved program by name.
 *
 * @param app - The verified-session scope the route joins.
 */
export async function agentConnectRoute(app: FastifyInstance): Promise<void> {
  app.get(
    '/auth/me/agents/connect',
    { onRequest: refuseEmbeddedLoad, config: { rateLimit: routeRateLimit(app.config.agent.browser.connectPage) } },
    async (request, reply) => {
      const { listConnectableClients, addresses } = request.server.agent;
      const { enabled, clients } = await listConnectableClients.execute();
      const body: ConnectAgentDto = {
        enabled,
        serverUrl: addresses.mcpResource,
        clients: clients.map(({ clientId, name, identity }) => ({ clientId, name, identity })),
      };
      return reply.header('cache-control', 'no-store').send(body);
    },
  );
}
