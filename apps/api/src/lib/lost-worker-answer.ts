import type { FastifyReply, FastifyRequest } from 'fastify';
import { AUDIT_GIT_PULL_UNDONE, type GitOperation, type GitOperationKind, type ProjectId, type UserId } from '@asciidocollab/domain';
import { sendChangedSinceOperationResponse, sendGitErrorResponse, sendGitWorkerUnavailableResponse } from './git-error-response';

/**
 * What a project's git operations looked like just before a change was asked of the worker, so that
 * an operation begun by that request can be told apart from every earlier one when its answer is lost.
 */
export interface OperationsBefore {
  /** The newest operation of the requested kind, or null when there was none. */
  readonly newestId: string | null;
  /**
   * For an undo, the operation waiting on a conflict, which abandoning the conflict ends without an
   * operation of its own. Null for every other kind: nothing else abandons a conflict.
   */
  readonly awaitingConflict: GitOperation | null;
}

/** What became of a change whose answer from the worker never arrived. */
export type LostAnswerOutcome =
  | { readonly status: 'not_begun' }
  | { readonly status: 'under_way'; readonly operation: GitOperation }
  | { readonly status: 'succeeded'; readonly operation: GitOperation }
  | { readonly status: 'refused'; readonly operation: GitOperation }
  | { readonly status: 'ended'; readonly operation: GitOperation };

/**
 * Notes where a project's git operations stand before a discard or an undo is sent to the worker.
 *
 * @param request - The request about to call the worker; its server's repositories are read.
 * @param projectId - The project the change is for.
 * @param kind - The kind of operation the worker begins for the change.
 * @returns The newest operation of that kind and the one waiting on a conflict, if any.
 * @throws {Error} Whatever the operation repository throws; nothing has been sent to the worker yet.
 */
export async function operationsBefore(
  request: FastifyRequest,
  projectId: ProjectId,
  kind: GitOperationKind,
): Promise<OperationsBefore> {
  const operations = request.server.repos.gitOperation;
  const [newest, active] = await Promise.all([
    operations.findMostRecentByKind(projectId, kind),
    operations.findActiveOperation(projectId),
  ]);
  return {
    newestId: newest === null ? null : newest.id.value,
    awaitingConflict: kind === 'UNDO_PULL' && active !== null && active.state === 'AWAITING_CONFLICT' ? active : null,
  };
}

/**
 * Finds out what became of a change whose answer was lost: the worker goes on with a request whatever
 * happens to the connection, so "unavailable" is only true when nothing was begun. Looks for an
 * operation of the kind that is newer than `before` and was begun by the caller, then (for an undo that
 * abandons a conflict, which begins none) for the audit entry saying the caller abandoned the operation
 * that was waiting on it. That entry is written once the conflict is abandoned, so an abandonment by
 * somebody else is not taken for the caller's success; one still running is answered as under way.
 *
 * @param request - The request whose call to the worker failed.
 * @param projectId - The project the change was for.
 * @param actorId - Who asked for it.
 * @param kind - The kind of operation the worker begins for it.
 * @param before - Where the project's operations stood before the call.
 * @returns `not_begun` when the worker never began the change, otherwise the operation and whether it
 *   is still under way, succeeded, was refused before it changed anything, or ended without succeeding.
 * @throws {Error} Whatever the operation repository throws.
 */
export async function outcomeOfLostAnswer(
  request: FastifyRequest,
  projectId: ProjectId,
  actorId: UserId,
  kind: GitOperationKind,
  before: OperationsBefore,
): Promise<LostAnswerOutcome> {
  const operations = request.server.repos.gitOperation;
  const newest = await operations.findMostRecentByKind(projectId, kind);
  if (newest !== null && newest.id.value !== before.newestId && newest.triggeredByUserId.equals(actorId)) {
    if (newest.state === 'QUEUED' || newest.state === 'RUNNING') return { status: 'under_way', operation: newest };
    if (newest.state === 'SUCCEEDED') return { status: 'succeeded', operation: newest };
    // Refused before it changed anything; the refusal is its error code.
    if (newest.state === 'ABORTED') return { status: 'refused', operation: newest };
    return { status: 'ended', operation: newest };
  }
  if (before.awaitingConflict !== null) {
    const abandoned = await operations.findById(before.awaitingConflict.id);
    if (abandoned?.state === 'ABORTED' && (await abandonedBy(request, actorId, abandoned))) {
      return { status: 'succeeded', operation: abandoned };
    }
    // Abandoning a conflict moves its operation to RUNNING while the files are restored. Who is running
    // it is not recorded until it is done, so this is the project still being changed rather than proof
    // that the caller's own undo is: it is answered as under way, which is true of the project either
    // way, and watched so that everybody hears when it is over.
    if (abandoned?.state === 'RUNNING') return { status: 'under_way', operation: abandoned };
  }
  return { status: 'not_begun' };
}

/** Whether the audit trail says `actorId` abandoned the conflict `operation` was waiting on. */
async function abandonedBy(request: FastifyRequest, actorId: UserId, operation: GitOperation): Promise<boolean> {
  const { items } = await request.server.repos.auditLog.findWithFilters(
    { userId: actorId.value, actionType: AUDIT_GIT_PULL_UNDONE },
    { page: 1, limit: 20 },
  );
  return items.some((entry) => entry.resourceId === operation.id.value);
}

/**
 * Answers a change whose answer from the worker was lost with what became of it: a change still under
 * way is watched, so everybody is told when it is done, and answered like one whose landing is
 * unfinished; one that was refused is answered with its refusal, as the worker would have, and
 * announces nothing since nothing changed; one that ended otherwise is announced and answered with its
 * own outcome; only one that never began is "unavailable".
 *
 * @param request - The request whose call to the worker failed.
 * @param reply - Fastify reply the answer is sent on.
 * @param projectId - The project the change was for.
 * @param outcome - What became of the change.
 * @param succeeded - Sends the route's own success answer for the operation that succeeded.
 * @returns The reply, sent.
 */
export function sendLostAnswerOutcome(
  request: FastifyRequest,
  reply: FastifyReply,
  projectId: ProjectId,
  outcome: LostAnswerOutcome,
  succeeded: (operation: GitOperation) => FastifyReply | Promise<FastifyReply>,
): FastifyReply | Promise<FastifyReply> {
  if (outcome.status === 'not_begun') return sendGitWorkerUnavailableResponse(reply);
  if (outcome.status === 'under_way') {
    request.server.gitOperationWatcher.watch(outcome.operation);
    return sendGitErrorResponse(reply, 'LandingUnfinishedError');
  }
  if (outcome.status === 'refused') {
    const refusal = outcome.operation.errorCode ?? 'GitCommandFailedError';
    // What would have been lost is not recorded on the operation, so the refusal comes without it.
    if (refusal === 'ChangedSinceOperationError') return sendChangedSinceOperationResponse(reply, undefined);
    return sendGitErrorResponse(reply, refusal);
  }
  request.server.fileTreeEventBus.emit(projectId.value, { type: 'tree-changed' });
  if (outcome.status === 'succeeded') return succeeded(outcome.operation);
  return sendGitErrorResponse(reply, outcome.operation.errorCode ?? 'GitCommandFailedError');
}

/**
 * Reads what became of a change whose answer was lost and sends it, falling back to "unavailable"
 * when even that cannot be read.
 *
 * @param request - The request whose call to the worker failed.
 * @param reply - Fastify reply the answer is sent on.
 * @param change - The project, the caller, the operation kind and where operations stood before.
 * @param succeeded - Sends the route's own success answer for the operation that succeeded.
 * @returns The reply, sent.
 */
export async function answerLostChange(
  request: FastifyRequest,
  reply: FastifyReply,
  change: { readonly projectId: ProjectId; readonly actorId: UserId; readonly kind: GitOperationKind; readonly before: OperationsBefore },
  succeeded: (operation: GitOperation) => FastifyReply | Promise<FastifyReply>,
): Promise<FastifyReply> {
  let outcome: LostAnswerOutcome;
  try {
    outcome = await outcomeOfLostAnswer(request, change.projectId, change.actorId, change.kind, change.before);
  } catch (error) {
    request.log.warn({ err: error, projectId: change.projectId.value }, 'could not read what became of a git change whose answer was lost');
    return sendGitWorkerUnavailableResponse(reply);
  }
  request.log.warn(
    { projectId: change.projectId.value, kind: change.kind, outcome: outcome.status },
    'the git worker did not answer a change in time; answering with what became of it',
  );
  return sendLostAnswerOutcome(request, reply, change.projectId, outcome, succeeded);
}
