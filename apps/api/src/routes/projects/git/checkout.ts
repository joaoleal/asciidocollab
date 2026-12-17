import type { FastifyInstance } from 'fastify';
import { ProjectId, UserId, isGitBranchName } from '@asciidocollab/domain';
import { GitWorkerTransportError } from '@asciidocollab/infrastructure';
import type { BranchSwitchConfirmCode, BranchSwitchConfirmDetails } from '@asciidocollab/shared';
import { getAuthenticatedUserId } from '../../../plugins/require-auth';
import { requireEditorRole } from '../../../lib/git-write-lock';
import { sendGitErrorResponse, sendGitWorkerUnavailableResponse } from '../../../lib/git-error-response';
import { enqueueGitOperation } from '../../../lib/git-enqueue';

/** Body accepted by `POST /projects/:projectId/git/checkout`. */
interface GitCheckoutBody {
  /** The branch to switch to. */
  name: string;
  /** Acknowledges that files open in live editing sessions may be affected by the switch. */
  confirmAffectsOpenFiles?: boolean;
  /**
   * Acknowledges that any uncommitted local changes should ride across the switch (stashed and
   * re-applied), rather than blocking the switch. Route-level only: never persisted onto the
   * enqueued `GitOperation` — the worker's switch handler already always preserves local edits.
   */
  stashLocal?: boolean;
}

/**
 * The confirmation-needed `409` envelope: the repo-standard `{ error: { code, message } }` plus
 * `details.requiredConfirmations`, naming EVERY unacknowledged condition so a single confirmed
 * retry can acknowledge them all at once.
 */
interface CheckoutConfirmResponseBody {
  /** The wire error envelope; `code` is the first unacknowledged condition, for callers that read only it. */
  error: { code: BranchSwitchConfirmCode; message: string; details: BranchSwitchConfirmDetails };
}

/** The user-facing sentence for each single unacknowledged condition. */
const CONFIRM_MESSAGES: Readonly<Record<BranchSwitchConfirmCode, string>> = {
  uncommitted_changes:
    'There are uncommitted local changes; retry with stashLocal to carry them across the switch.',
  open_files_need_confirm:
    'Files are open in live editing sessions; switching branches may change them. Retry with confirmation.',
};

/** The sentence for both conditions at once, naming both acknowledgements the retry must carry. */
const COMBINED_CONFIRM_MESSAGE =
  'There are uncommitted local changes and files open in live editing sessions; retry with both stashLocal and confirmAffectsOpenFiles to switch.';

/**
 * Registers `POST /projects/:projectId/git/checkout` — starts switching the project's checked-out
 * branch. ASYNCHRONOUS, like pull/push: this route never calls the git-worker's checkout RPC (there
 * isn't one — checkout only runs through the worker's queue). It only enqueues a `BRANCH_SWITCH`
 * `GitOperation` and answers `202`; the worker claims and runs it, and the outcome — a clean
 * switch, entering `AWAITING_CONFLICT`, or a failure — is observable only later, via the existing
 * `GET /projects/:projectId/git/operations/:opId` route.
 *
 * Requires EDITOR tier or above; that gate runs BEFORE any enqueue. Two conditions then need the
 * caller's acknowledgement before a switch is queued:
 *
 * 1. **Uncommitted changes.** Unlike pull/push, a branch switch touches the working tree directly,
 *    so this route reads the live status via `gitWorkerClient.getStatus` first. Any pending change
 *    needs `stashLocal: true`. `stashLocal` itself is never written onto the operation — see
 *    {@link GitCheckoutBody}.
 * 2. **Open files.** As with pull: documents open in live editing sessions anywhere in the project
 *    need `confirmAffectsOpenFiles: true`.
 *
 * Both are evaluated before answering, and a single `409` reports every unacknowledged one in
 * `error.details.requiredConfirmations` (with `error.code` the first of them, in the order above).
 * Reporting them one at a time used to make the combined case impossible to get through: a
 * retry acknowledging the condition it was told about was refused for the other one.
 *
 * **Another operation already active.** A project may only have one active operation at a time, so
 * switching while one is queued or running answers `409 git_operation_in_progress` — the same code,
 * from the same shared error table, that the synchronous git routes answer for it.
 *
 * Any other refusal (a missing repository, a genuine merge conflict, a command failure) surfaces
 * later through the operation's state, not synchronously from this route.
 *
 * @param app - The Fastify instance the endpoint is registered on.
 */
export async function gitCheckoutRoutes(app: FastifyInstance): Promise<void> {
  app.post<{ Params: { projectId: string }; Body: GitCheckoutBody }>(
    '/api/projects/:projectId/git/checkout',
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
          required: ['name'],
          properties: {
            name: { type: 'string', minLength: 1 },
            confirmAffectsOpenFiles: { type: 'boolean' },
            stashLocal: { type: 'boolean' },
          },
        },
      },
    },
    async (request, reply) => {
      const actorId = UserId.create(getAuthenticatedUserId(request));
      const projectId = ProjectId.create(request.params.projectId);

      const editorCheck = await requireEditorRole(request, actorId, projectId);
      if (!editorCheck.success) {
        return sendGitErrorResponse(reply, editorCheck.error.name);
      }

      if (!isGitBranchName(request.body.name)) {
        return sendGitErrorResponse(reply, 'ValidationError');
      }

      const required: BranchSwitchConfirmCode[] = [];

      if (request.body.stashLocal !== true) {
        let statusResult;
        try {
          statusResult = await request.server.stores.gitWorkerClient.getStatus({
            projectId: projectId.value,
            actorId: actorId.value,
          });
        } catch (error) {
          if (error instanceof GitWorkerTransportError) {
            return sendGitWorkerUnavailableResponse(reply);
          }
          throw error;
        }

        if (!statusResult.ok) {
          return sendGitErrorResponse(reply, statusResult.error, statusResult.path);
        }

        if (statusResult.data.changes.length > 0) required.push('uncommitted_changes');
      }

      if (request.body.confirmAffectsOpenFiles !== true) {
        const activeDocumentIds = await request.server.repos.collaborationSession.findActiveDocumentIds(
          projectId,
        );
        if (activeDocumentIds.length > 0) required.push('open_files_need_confirm');
      }

      const [primary] = required;
      if (primary !== undefined) {
        return reply.status(409).send({
          error: {
            code: primary,
            message: required.length > 1 ? COMBINED_CONFIRM_MESSAGE : CONFIRM_MESSAGES[primary],
            details: { requiredConfirmations: required },
          },
        } satisfies CheckoutConfirmResponseBody);
      }

      const enqueued = await enqueueGitOperation(request, {
        projectId,
        kind: 'BRANCH_SWITCH',
        triggeredByUserId: actorId,
        branch: request.body.name,
      });
      if (!enqueued.success) {
        return sendGitErrorResponse(reply, enqueued.error.name);
      }

      return reply.status(202).send({
        operationId: enqueued.value.id.value,
        projectId: projectId.value,
      });
    },
  );
}
