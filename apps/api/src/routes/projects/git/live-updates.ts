import type { FastifyInstance } from 'fastify';
import { GetLiveUpdateModeUseCase, ProjectId, UserId } from '@asciidocollab/domain';
import type { GitLiveUpdatesDto, GitProvider } from '@asciidocollab/shared';
import { isGitProvider } from '@asciidocollab/shared';
import { getAuthenticatedUserId } from '../../../plugins/require-auth';
import { requireProjectMembership } from '../../../lib/git-write-lock';
import { sendGitErrorResponse } from '../../../lib/git-error-response';

/**
 * Registers `GET /api/projects/:projectId/git/live-updates` — how remote changes currently reach the
 * project: by provider webhook (`mode: 'webhook'`, a push lands within seconds and background
 * fetching drops to an infrequent safety net) or by background polling (`mode: 'polling'`, with the
 * `reason` webhooks are not in use — still pending, or refused by the provider for a stated cause,
 * with the provider's own sanitised words when it gave any). A registered webhook also says whether
 * its deliveries are known to arrive: none yet, arriving, or found missing by a fetch that saw a
 * remote change no delivery announced.
 *
 * A cheap read of stored state: registration itself happens in the git-worker, the only process
 * allowed to call a provider's API. Any project member (viewer tier and up) may read it; the route
 * gates membership before reading anything.
 *
 * @param app - The Fastify instance the endpoint is registered on.
 */
export async function gitLiveUpdatesRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { projectId: string } }>(
    '/api/projects/:projectId/git/live-updates',
    {
      schema: {
        params: {
          type: 'object',
          required: ['projectId'],
          properties: { projectId: { type: 'string' } },
        },
      },
    },
    async (request, reply) => {
      const actorId = UserId.create(getAuthenticatedUserId(request));
      const projectId = ProjectId.create(request.params.projectId);

      const membershipCheck = await requireProjectMembership(request, actorId, projectId);
      if (!membershipCheck.success) {
        return sendGitErrorResponse(reply, membershipCheck.error.name);
      }

      const webhookRepository = request.server.services.repositoryWebhookRepository;
      if (webhookRepository === undefined) {
        return reply
          .status(503)
          .send({ error: { code: 'SERVICE_UNAVAILABLE', message: 'Live-update status is not available' } });
      }

      const useCase = new GetLiveUpdateModeUseCase(request.server.repos.gitRepository, webhookRepository);
      const result = await useCase.execute({ projectId });
      if (!result.success) {
        return sendGitErrorResponse(reply, result.error.name);
      }

      const { mode, reason, delivery, failureDetail, lastDeliveryAt, provider } = result.value;
      const wireProvider: GitProvider | undefined = isGitProvider(provider) ? provider : undefined;
      if (wireProvider === undefined) {
        // A stored provider the wire contract does not know would be a schema drift, not a user error.
        throw new TypeError('Stored git provider is not a known wire provider');
      }
      const dto: GitLiveUpdatesDto = {
        mode,
        reason,
        delivery,
        failureDetail,
        lastDeliveryAt: lastDeliveryAt === null ? null : lastDeliveryAt.toISOString(),
        provider: wireProvider,
      };
      return reply.status(200).send(dto);
    },
  );
}
