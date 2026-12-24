import fp from 'fastify-plugin';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { comesFromMcpServer } from './agent-internal-secret';

async function httpsRedirectPlugin(app: FastifyInstance): Promise<void> {
  if (!app.config.api.httpsRedirect) {
    return;
  }

  // Fastify reads X-Forwarded-Proto into `request.protocol` only from a caller its `trustProxy` trusts,
  // which is the same setting, so a header from anyone else cannot skip the redirect. The MCP server calls on the
  // internal network, past the proxy that sets it, and would follow the redirect out to the public address.
  app.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
    if (request.protocol === 'http' && !comesFromMcpServer(request)) {
      const hostHeader = request.headers.host;
      const host = (typeof hostHeader === 'string' ? hostHeader : null) ?? request.hostname;
      const url = request.url;
      reply.redirect(`https://${host}${url}`, 301);
    }
  });
}

export const httpsRedirectPluginWrapped = fp(httpsRedirectPlugin, {
  name: 'https-redirect-plugin',
});
