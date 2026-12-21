import type { AgentRequest } from '../../entities/agent/agent-request';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import type { ReviewCommentId } from '../../value-objects/ids/review-comment-id';
import type { UserId } from '../../value-objects/ids/user-id';

/** Persistence for the times agents were addressed in review threads. A request goes with its comment. */
export interface AgentRequestRepository {
  /**
   * Stores a request.
   *
   * @param request - Who addressed which agent, and whether it was asked.
   * @returns Resolves once stored.
   * @throws {Error} Only on a storage failure.
   */
  save(request: AgentRequest): Promise<void>;

  /**
   * Lists the requests made in some comments.
   *
   * @param commentIds - Comments, tasks and replies.
   * @returns Their requests, oldest first.
   * @throws {Error} Only on a storage failure.
   */
  listForComments(commentIds: readonly ReviewCommentId[]): Promise<AgentRequest[]>;

  /**
   * Finds what an agent answers when it works in a thread: the last request that reached it there, in the
   * thread's first item or in any reply.
   *
   * @param threadId - The first item of the thread.
   * @param grantId - The agent's grant.
   * @returns The request, or null when the agent was never asked there.
   * @throws {Error} Only on a storage failure.
   */
  findLastDelivered(threadId: ReviewCommentId, grantId: AgentGrantId): Promise<AgentRequest | null>;

  /**
   * Ends the requests made in one comment by anybody but its editor, because its text is about to change:
   * they become not delivered, with `TEXT_CHANGED` as the reason. Those never delivered keep theirs.
   *
   * @param commentId - The comment, task or reply being rewritten; its replies are not looked at.
   * @param editorId - Who rewrites it.
   * @returns Resolves once stored.
   * @throws {Error} Only on a storage failure.
   */
  withdrawAskedByOthers(commentId: ReviewCommentId, editorId: UserId): Promise<void>;
}
