import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AGENT_INTERNAL_SECRET_HEADER } from '@asciidocollab/shared';
import { notFoundHandler } from './error-handler';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set when an internal agent route turned the caller away, so that no later hook adds a header that gives the route away. */
    agentCallerRefused?: boolean;
  }
}

/**
 * Hashes a secret, so that two of any length compare in the same time.
 *
 * @param secret - The configured or the presented value.
 * @returns Its SHA-256.
 */
function digest(secret: string): Buffer {
  return createHash('sha256').update(secret).digest();
}

/**
 * Tells whether a request proves that it comes from the MCP server.
 *
 * @param request - Any request; only its service secret header is read.
 * @returns True when the header holds the configured secret; always false while none is configured.
 */
export function comesFromMcpServer(request: FastifyRequest): boolean {
  const presented = request.headers[AGENT_INTERNAL_SECRET_HEADER];
  if (typeof presented !== 'string') return false;
  const configured = request.server.config.agent.internalSecret;
  if (configured === '') return false;
  return timingSafeEqual(digest(configured), digest(presented));
}

/**
 * Closes a scope to everyone but the MCP server. The check is the scope's first hook, before the body is read, and
 * anyone else gets the answer of a route that does not exist, for the scope's unknown paths as well. Install it before
 * any other hook of the scope.
 *
 * @param scope - The encapsulated scope of internal agent routes.
 */
export function installAgentInternalSecretGuard(scope: FastifyInstance): void {
  scope.addHook('onRequest', async (request, reply) => {
    if (comesFromMcpServer(request)) return;
    request.agentCallerRefused = true;
    notFoundHandler(request, reply);
    return reply;
  });
}
