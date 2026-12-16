import type { FastifyInstance } from 'fastify';
import { ProjectId, UserId } from '@asciidocollab/domain';
import { GitWorkerTransportError } from '@asciidocollab/infrastructure';
import { GIT_ACCOUNT_USERNAME_MAX_LENGTH } from '@asciidocollab/shared';
import { getAuthenticatedUserId } from '../../../plugins/require-auth';
import { requireOwnerRole } from '../../../lib/git-write-lock';
import { sendGitErrorResponse, sendGitWorkerUnavailableResponse } from '../../../lib/git-error-response';

/** Body accepted by `PUT /projects/:projectId/git/credential`. */
interface GitCredentialBody {
  /** The plaintext access token to authenticate with. Never echoed back or logged. */
  token: string;
  /**
   * The account username the new token belongs to (a Bitbucket Data Center personal token).
   * Replaces the stored one; omitted clears it. Never echoed back or logged.
   */
  accountUsername?: string;
}

/**
 * Registers `PUT /projects/:projectId/git/credential` — rotates the access credential stored for
 * a project's already-connected remote, refusing a token that does not work.
 *
 * SYNCHRONOUS, and routed through the git-worker's internal `credential/rotate` RPC rather than
 * writing the store here: `RotateGitCredentialUseCase` (constructed worker-side, the only process
 * that runs git) first runs an authenticated `git ls-remote` against the connected remote — under
 * the worker's egress allowlist and SSRF guard — and stores the new token only if the remote accepts
 * it. A rejected, under-scoped, or uncheckable token is answered with its typed refusal and the
 * previous credential stays in place. The use case also re-admits a `NEEDS_REAUTH` repository and
 * records the rotation in the audit log (carrying the provider, never the token).
 *
 * OWNER-gated; the use case gates OWNER itself, and the `requireOwnerRole` check here is
 * defense-in-depth that runs before any worker call.
 *
 * @param app - The Fastify instance the endpoint is registered on.
 */
export async function gitCredentialRoutes(app: FastifyInstance): Promise<void> {
  app.put<{ Params: { projectId: string }; Body: GitCredentialBody }>(
    '/api/projects/:projectId/git/credential',
    {
      config: {
        rateLimit: {
          max: app.config.git.rateLimitMax,
          timeWindow: app.config.git.rateLimitWindow,
        },
      },
      schema: {
        params: {
          type: 'object',
          required: ['projectId'],
          properties: { projectId: { type: 'string' } },
        },
        body: {
          type: 'object',
          required: ['token'],
          properties: {
            token: { type: 'string', minLength: 1 },
            accountUsername: { type: 'string', maxLength: GIT_ACCOUNT_USERNAME_MAX_LENGTH },
          },
        },
      },
    },
    async (request, reply) => {
      const actorId = UserId.create(getAuthenticatedUserId(request));
      const projectId = ProjectId.create(request.params.projectId);

      const ownerCheck = await requireOwnerRole(request, actorId, projectId);
      if (!ownerCheck.success) {
        return sendGitErrorResponse(reply, ownerCheck.error.name);
      }

      let result;
      try {
        result = await request.server.stores.gitWorkerClient.rotateCredential({
          projectId: projectId.value,
          actorId: actorId.value,
          token: request.body.token,
          ...(request.body.accountUsername === undefined ? {} : { accountUsername: request.body.accountUsername }),
        });
      } catch (error) {
        if (error instanceof GitWorkerTransportError) {
          return sendGitWorkerUnavailableResponse(reply);
        }
        throw error;
      }

      if (!result.ok) {
        return sendGitErrorResponse(reply, result.error);
      }

      return reply.status(200).send({ tokenHint: result.data.tokenHint });
    },
  );
}
