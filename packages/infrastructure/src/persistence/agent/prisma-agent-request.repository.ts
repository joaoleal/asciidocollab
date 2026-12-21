import type { AgentRequest as AgentRequestRow, PrismaClient } from '@prisma/client';
import { AgentGrantId, AgentRequest, AgentRequestId, ReviewCommentId, UserId } from '@asciidocollab/domain';
import type { AgentRequestRepository } from '@asciidocollab/domain';

/**
 * Rebuilds a request from its row, through the entity's own validation.
 *
 * @param row - The stored row.
 * @returns The request.
 */
function toDomain(row: AgentRequestRow): AgentRequest {
  return AgentRequest.create({
    id: AgentRequestId.create(row.id),
    commentId: ReviewCommentId.create(row.commentId),
    grantId: AgentGrantId.create(row.grantId),
    requestedById: UserId.create(row.requestedById),
    delivered: row.delivered,
    notDeliveredReason: row.notDeliveredReason,
    createdAt: row.createdAt,
  });
}

/** Stores in `agent_requests` when agents were addressed; the database deletes a request with its comment. */
export class PrismaAgentRequestRepository implements AgentRequestRepository {
  /** Wraps the shared Prisma client. */
  constructor(
    /** Client for the instance database. */
    private readonly prisma: PrismaClient,
  ) {}

  /**
   * The comment's row is locked against rewriting until the request is in, so a rewrite either is seen
   * here or finds the request.
   *
   * @param request - Who addressed which agent, and whether it is to be asked.
   * @param askedText - The text the request was made against.
   * @returns The request as stored.
   * @throws {Error} Only on a storage failure, a deleted comment included.
   */
  async save(request: AgentRequest, askedText: string): Promise<AgentRequest> {
    return this.prisma.$transaction(async (transaction) => {
      const [comment] = await transaction.$queryRaw<{ body: string }[]>`
        SELECT body FROM review_comments WHERE id = ${request.commentId.value}::uuid FOR SHARE
      `;
      const stored = request.delivered && comment?.body !== askedText ? request.afterTextChanged() : request;
      await transaction.agentRequest.create({
        data: {
          id: stored.id.value,
          commentId: stored.commentId.value,
          grantId: stored.grantId.value,
          requestedById: stored.requestedById.value,
          delivered: stored.delivered,
          notDeliveredReason: stored.notDeliveredReason,
          createdAt: stored.createdAt,
        },
      });
      return stored;
    });
  }

  /**
   * @param commentIds - Comments, tasks and replies.
   * @returns Their requests, oldest first.
   * @throws {Error} Only on a storage failure.
   */
  async listForComments(commentIds: readonly ReviewCommentId[]): Promise<AgentRequest[]> {
    if (commentIds.length === 0) return [];
    const rows = await this.prisma.agentRequest.findMany({
      where: { commentId: { in: commentIds.map((id) => id.value) } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => toDomain(row));
  }

  /**
   * @param threadId - The first item of the thread.
   * @param grantId - The agent's grant.
   * @returns The last request that reached the agent there, or null.
   * @throws {Error} Only on a storage failure.
   */
  async findLastDelivered(threadId: ReviewCommentId, grantId: AgentGrantId): Promise<AgentRequest | null> {
    const row = await this.prisma.agentRequest.findFirst({
      where: {
        grantId: grantId.value,
        delivered: true,
        OR: [{ commentId: threadId.value }, { comment: { parentId: threadId.value } }],
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return row === null ? null : toDomain(row);
  }

  /**
   * @param commentId - The comment, task or reply being rewritten.
   * @param editorId - Who rewrites it.
   * @returns Resolves once the requests of others there are ended.
   * @throws {Error} Only on a storage failure.
   */
  async withdrawAskedByOthers(commentId: ReviewCommentId, editorId: UserId): Promise<void> {
    await this.prisma.agentRequest.updateMany({
      where: { commentId: commentId.value, delivered: true, requestedById: { not: editorId.value } },
      data: { delivered: false, notDeliveredReason: 'TEXT_CHANGED' },
    });
  }
}
