import type { FastifyInstance, FastifyRequest } from 'fastify';
import { InvalidAgentTokenError } from '@asciidocollab/domain';
import { agentTokenExchangeSchema } from '@asciidocollab/shared';
import type { AgentTokenExchangeDto } from '@asciidocollab/shared';
import { addressKey } from '../../lib/client-address';
import { installAgentInternalSecretGuard } from '../../plugins/agent-internal-secret';
import { installOAuthErrorHandling, sendOAuthError } from '../../plugins/agent-problem-details';
import { installFailedAuthenticationGuard } from '../../plugins/agent-rate-limit';
import { routeRateLimit, sendOAuthFailure } from '../oauth/oauth-http';

/** Largest body read, in bytes: one token and its JSON. */
const BODY_LIMIT = 2048;

/** Where the MCP server exchanges tokens. */
export const AGENT_EXCHANGE_PATH = '/internal/agent/exchange';

/**
 * Names where the assistant of an exchange is: the address the MCP server forwards.
 *
 * @param request - A call of the MCP server, which forwards the assistant's address in `X-Forwarded-For`.
 * @returns The address, in full.
 */
function assistantAddress(request: FastifyRequest): string {
  return request.server.agent.failedAuthentication.clientAddressOf(request);
}

/**
 * Registers the exchange of an assistant's MCP token for a short-lived agent-interface token. Only the MCP server gets
 * an answer other than an unknown route's. A refused token counts as a failed authentication of the assistant the MCP
 * server names, and so does the request limit: every assistant on MCP exchanges from that server's address.
 *
 * It runs on the public server, beside the agent interface the MCP server calls next, and the edge has no route to it.
 *
 * @param app - The server the route is mounted on.
 */
export async function agentExchangeRoute(app: FastifyInstance): Promise<void> {
  await app.register(async (scope) => {
    installAgentInternalSecretGuard(scope);
    installOAuthErrorHandling(scope);
    installFailedAuthenticationGuard(scope, (request) => request.server.agent.failedAuthentication);
    const rateLimit = { ...routeRateLimit(app.config.agent.oauth.exchange), keyGenerator: (request: FastifyRequest) => addressKey(assistantAddress(request)) };
    scope.post<{ Body: unknown }>(AGENT_EXCHANGE_PATH, { bodyLimit: BODY_LIMIT, config: { rateLimit } }, async (request, reply) => {
      const body = agentTokenExchangeSchema.safeParse(request.body);
      if (!body.success) return sendOAuthError(reply, 400, 'invalid_request', 'Send the token as JSON: { "token": "…" }.');
      const { agent } = request.server;
      const address = assistantAddress(request);
      const result = await agent.exchangeMcp.execute({
        token: body.data.token,
        context: { ipAddress: address, userAgent: request.headers['user-agent'] },
      });
      if (result.success) {
        const { accessToken, expiresIn, personId } = result.value;
        const answer: AgentTokenExchangeDto = { accessToken, expiresIn, personId: personId.value };
        return reply.header('cache-control', 'no-store').send(answer);
      }
      if (!(result.error instanceof InvalidAgentTokenError)) return sendOAuthFailure(reply, result.error);
      agent.failedAuthentication.recordFailure(address);
      return reply.status(401).header('cache-control', 'no-store').send({ error: 'invalid_token' });
    });
  });
}
