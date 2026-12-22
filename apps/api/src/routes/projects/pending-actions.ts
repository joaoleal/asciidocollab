import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  AgentStateTransitionError,
  GitOperationInProgressError,
  PendingActionId,
  PendingActionNotFoundError,
  PermissionDeniedError,
  ProjectId,
  ProjectNotFoundError,
  ReauthenticationRequiredError,
  UserId,
  mediaTypeEssence,
} from '@asciidocollab/domain';
import type { DomainError } from '@asciidocollab/domain';
import type { PendingActionDecisionDto } from '@asciidocollab/shared';
import { sendGitOperationInProgressError } from '../../lib/git-write-lock';
import { requestContextFrom } from '../../lib/request-context';
import { buildAttachmentDisposition, sanitizeContentDispositionFilename } from '../../lib/sanitize-filename';
import { getAuthenticatedUserId } from '../../plugins/require-auth';
import { routeRateLimit } from '../oauth/oauth-http';
import { SVG_SANDBOX_POLICY } from './assets';
import '../../types/session';

const UUID = { type: 'string', format: 'uuid' } as const;
const PARAMETERS = { type: 'object', required: ['projectId', 'actionId'], properties: { projectId: UUID, actionId: UUID } } as const;

/**
 * Sends why a decision was not recorded.
 *
 * @param reply - Fastify reply of the browser's request.
 * @param error - What the use case returned.
 * @returns The sent reply.
 */
function sendDecisionFailure(reply: FastifyReply, error: DomainError): FastifyReply {
  if (error instanceof PermissionDeniedError) return reply.status(403).send({ error: { code: 'FORBIDDEN', message: 'Permission denied' } });
  if (error instanceof PendingActionNotFoundError) return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Request not found' } });
  if (error instanceof GitOperationInProgressError) return sendGitOperationInProgressError(reply);
  if (error instanceof ReauthenticationRequiredError) {
    return reply.status(401).send({ error: { code: 'reauth_required', message: 'Enter your password again to approve this' } });
  }
  if (error instanceof AgentStateTransitionError) {
    return reply.status(409).send({ error: { code: 'not_waiting', message: 'Somebody decided this already, or it expired' } });
  }
  return reply.status(500).send({ error: { code: 'INTERNAL_ERROR', message: 'The decision could not be recorded' } });
}

/**
 * Registers what the agent's user and project owners do with an agent's request: approve it, which runs
 * it at once, or reject it; and, for every member, the new image a request would write. Authorization is the use cases'; an approval waits for git inside its use case.
 * Each route has its own rate limit.
 *
 * @param app - The verified-session scope the routes join.
 */
export async function pendingActionRoutes(app: FastifyInstance): Promise<void> {
  const limits = app.config.agent.browser;
  const decisions = [
    { verb: 'approve', limit: limits.pendingActionApprove, useCase: 'approvePendingAction' },
    { verb: 'reject', limit: limits.pendingActionReject, useCase: 'rejectPendingAction' },
  ] as const;
  app.get<{ Params: { projectId: string; actionId: string } }>(
    '/projects/:projectId/pending-actions/:actionId/image',
    { schema: { params: PARAMETERS } },
    async (request, reply) => {
      const result = await request.server.agent.readPendingActionImage.execute({
        actorId: UserId.create(getAuthenticatedUserId(request)),
        projectId: ProjectId.create(request.params.projectId),
        actionId: PendingActionId.create(request.params.actionId),
      });
      if (!result.success) {
        if (result.error instanceof ProjectNotFoundError) return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Project not found' } });
        return sendDecisionFailure(reply, result.error);
      }
      const { mediaType, bytes, filename } = result.value;
      reply
        .header('Content-Type', mediaType)
        .header('Content-Disposition', buildAttachmentDisposition(filename, sanitizeContentDispositionFilename(filename) || 'image'))
        .header('X-Content-Type-Options', 'nosniff')
        .header('Cache-Control', 'no-store');
      // Never changed or drawn here: an SVG is sandboxed, so opened on its own it runs no script and loads nothing.
      if (mediaTypeEssence(mediaType) === 'image/svg+xml') reply.header('Content-Security-Policy', SVG_SANDBOX_POLICY);
      return reply.send(bytes);
    },
  );

  for (const { verb, limit, useCase } of decisions) {
    app.post<{ Params: { projectId: string; actionId: string } }>(
      `/projects/:projectId/pending-actions/:actionId/${verb}`,
      { schema: { params: PARAMETERS }, config: { rateLimit: routeRateLimit(limit) } },
      async (request, reply): Promise<PendingActionDecisionDto | FastifyReply> => {
        const { reauthAt } = request.session;
        const result = await request.server.agent[useCase].execute({
          actorId: UserId.create(getAuthenticatedUserId(request)),
          projectId: ProjectId.create(request.params.projectId),
          actionId: PendingActionId.create(request.params.actionId),
          reauthenticatedAt: reauthAt === undefined ? null : new Date(reauthAt),
          context: requestContextFrom(request),
        });
        if (!result.success) return sendDecisionFailure(reply, result.error);
        return { state: result.value.state, failureReason: result.value.failureReason };
      },
    );
  }
}
