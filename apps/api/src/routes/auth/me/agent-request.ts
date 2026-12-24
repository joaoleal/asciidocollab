import type { FastifyInstance, FastifyReply } from 'fastify';
import { AgentRequestsFullError, UserId } from '@asciidocollab/domain';
import type { AgentRequestView, DomainError, Result } from '@asciidocollab/domain';
import { AGENT_REQUESTS_FULL_CODE } from '@asciidocollab/shared';
import type { AgentRequestDto } from '@asciidocollab/shared';
import { requestContextFrom } from '../../../lib/request-context';
import { refuseEmbeddedLoad } from '../../../plugins/refuse-embedded-load';
import { getAuthenticatedUserId } from '../../../plugins/require-auth';
import { sendBrowserOAuthFailure } from '../../oauth/decision';
import { routeRateLimit } from '../../oauth/oauth-http';

/** The one member both routes take: the `client_id` the program sent. */
const programSchema = {
  type: 'object',
  required: ['clientId'],
  additionalProperties: false,
  properties: { clientId: { type: 'string', minLength: 1, maxLength: 512 } },
} as const;

/**
 * Answers where a program stands, or why that is not told.
 *
 * @param reply - Fastify reply the answer is sent on.
 * @param result - What the use case found.
 * @returns The sent reply.
 */
function sendStanding(reply: FastifyReply, result: Result<AgentRequestView, DomainError>): FastifyReply {
  reply.header('cache-control', 'no-store');
  if (!result.success) {
    if (!(result.error instanceof AgentRequestsFullError)) return sendBrowserOAuthFailure(reply, result.error);
    return reply.status(429).send({ error: { code: AGENT_REQUESTS_FULL_CODE, message: result.error.message } });
  }
  const { clientId, host, name, status } = result.value;
  const data: AgentRequestDto = { clientId, host, name, status };
  return reply.send({ data });
}

/**
 * Registers what the page for a program that is not approved yet uses: `GET /auth/me/agent-request` tells where the
 * program stands, and `POST` asks an administrator for it. Only the `POST` stores anything, and it takes JSON from our
 * own origin, so neither a link nor an image nor a form in a document can ask in the reader's name.
 *
 * @param app - The verified-session scope the routes join.
 */
export async function agentRequestRoutes(app: FastifyInstance): Promise<void> {
  const limits = app.config.agent.browser;

  app.get<{ Querystring: { clientId: string } }>(
    '/auth/me/agent-request',
    { onRequest: refuseEmbeddedLoad, schema: { querystring: programSchema }, config: { rateLimit: routeRateLimit(limits.agentRequestStatus) } },
    async (request, reply) => sendStanding(reply, await request.server.agent.requestStatus.execute(request.query.clientId)),
  );

  app.post<{ Body: { clientId: string } }>(
    '/auth/me/agent-request',
    { schema: { body: programSchema }, config: { rateLimit: routeRateLimit(limits.agentRequest) } },
    async (request, reply) => {
      const result = await request.server.agent.requestClient.execute({
        clientId: request.body.clientId,
        userId: UserId.create(getAuthenticatedUserId(request)),
        context: requestContextFrom(request),
      });
      return sendStanding(reply, result);
    },
  );
}
