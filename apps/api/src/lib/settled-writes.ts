import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ProjectId } from '@asciidocollab/domain';
import { sendGitErrorResponse } from './git-error-response';

/**
 * How long a discard, its preview or an undo waits for the project's other writes (a large folder still
 * being deleted, say) before refusing. Short enough to answer well within the worker and proxy timeouts;
 * the client simply asks again.
 */
export const CONTENT_WRITES_SETTLE_TIMEOUT_MS = 10_000;

/**
 * Waits until no request is writing the project's files any more, answering `409 changes_not_settled`
 * when that takes too long: what the project holds could not be established yet.
 *
 * @param request - The request being served, giving access to the write tracker.
 * @param reply - Used to send the refusal.
 * @param projectId - The project whose writes must have landed.
 * @returns True when the caller may go on; false when the refusal was already sent.
 */
export async function requireSettledWrites(
  request: FastifyRequest,
  reply: FastifyReply,
  projectId: ProjectId,
): Promise<boolean> {
  if (await request.server.contentWrites.settled(projectId.value, CONTENT_WRITES_SETTLE_TIMEOUT_MS)) return true;
  sendGitErrorResponse(reply, 'ChangesNotSettledError');
  return false;
}
