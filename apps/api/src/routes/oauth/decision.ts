import type { FastifyInstance, FastifyReply } from 'fastify';
import { AgentOAuthError, AgentRefusedError, DeviceCodeLockedError, UserId } from '@asciidocollab/domain';
import type { DomainError } from '@asciidocollab/domain';
import { getAuthenticatedUserId } from '../../plugins/require-auth';
import { requestContextFrom } from '../../lib/request-context';
import { routeRateLimit } from './oauth-http';
import '../../types/session';

/** The consent page's answer. */
interface DecisionBody {
  requestId: string;
  approve: boolean;
  scopes?: string[];
  projects?: string[];
  paths?: string[];
  expiresAt?: string;
  allowRequestsFromEditors?: boolean;
}

/** Longest list the consent page may send. */
const MAX_ITEMS = 500;

const decisionSchema = {
  type: 'object',
  required: ['requestId', 'approve'],
  additionalProperties: false,
  properties: {
    requestId: { type: 'string', minLength: 1, maxLength: 65_536 },
    approve: { type: 'boolean' },
    scopes: { type: 'array', maxItems: MAX_ITEMS, items: { type: 'string', maxLength: 64 } },
    projects: { type: 'array', maxItems: MAX_ITEMS, items: { type: 'string', maxLength: 64 } },
    paths: { type: 'array', maxItems: MAX_ITEMS, items: { type: 'string', maxLength: 1024 } },
    expiresAt: { type: 'string', format: 'date-time' },
    allowRequestsFromEditors: { type: 'boolean' },
  },
} as const;

/**
 * Answers a browser OAuth route's error result in the browser routes' `{ error: { code, message } }` shape.
 *
 * @param reply - Fastify reply the answer is sent on.
 * @param error - The use case's error.
 * @returns The sent reply.
 */
export function sendBrowserOAuthFailure(reply: FastifyReply, error: DomainError): FastifyReply {
  if (error instanceof AgentRefusedError) {
    return reply.status(403).send({ error: { code: error.refusal.reason.toUpperCase(), message: error.refusal.detail } });
  }
  if (error instanceof DeviceCodeLockedError) {
    const seconds = Math.max(1, Math.ceil((error.lockedUntil.getTime() - Date.now()) / 1000));
    return reply.status(429).header('retry-after', String(seconds)).send({ error: { code: 'DEVICE_CODE_LOCKED', message: error.message } });
  }
  const code = error instanceof AgentOAuthError ? error.code : 'invalid_request';
  return reply.status(400).send({ error: { code, message: error.message } });
}

/**
 * Registers `POST /oauth/authorize/decision`, the consent page's answer (session and origin checked by
 * the browser scope it is registered in). The page navigates by script to `redirectTo`.
 *
 * @param app - The Fastify instance.
 */
export async function oauthDecisionRoute(app: FastifyInstance): Promise<void> {
  app.post<{ Body: DecisionBody }>(
    '/oauth/authorize/decision',
    { schema: { body: decisionSchema }, config: { rateLimit: routeRateLimit(app.config.agent.oauth.decision) } },
    async (request, reply) => {
      const { body } = request;
      const expiresAt = body.expiresAt === undefined ? new Date(Number.NaN) : new Date(body.expiresAt);
      const result = await request.server.agent.decideConsent.execute({
        requestId: body.requestId,
        userId: UserId.create(getAuthenticatedUserId(request)),
        approve: body.approve,
        scopes: body.scopes ?? [],
        projectIds: body.projects ?? [],
        pathPatterns: body.paths ?? [],
        expiresAt,
        allowRequestsFromEditors: body.allowRequestsFromEditors ?? false,
        context: requestContextFrom(request),
      });
      if (!result.success) return sendBrowserOAuthFailure(reply, result.error);
      return reply.header('cache-control', 'no-store').send({ redirectTo: result.value.redirectTo });
    },
  );
}
