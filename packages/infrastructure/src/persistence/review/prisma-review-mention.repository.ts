import type { PrismaClient } from '@prisma/client';
import { AgentGrantId, ReviewCommentId, ReviewMention, ReviewMentionId, UserId } from '@asciidocollab/domain';
import type { ReviewMentionRepository } from '@asciidocollab/domain';

/** Stores in `review_mentions` whom comments name; the database deletes a mention with its comment. */
export class PrismaReviewMentionRepository implements ReviewMentionRepository {
  /** Wraps the shared Prisma client. */
  constructor(
    /** Client for the instance database. */
    private readonly prisma: PrismaClient,
  ) {}

  /**
   * @param mentions - Everyone a stored comment names.
   * @returns Resolves once stored.
   * @throws {Error} Only on a storage failure.
   */
  async saveMany(mentions: readonly ReviewMention[]): Promise<void> {
    if (mentions.length === 0) return;
    await this.prisma.reviewMention.createMany({
      data: mentions.map((mention) => ({
        id: mention.id.value,
        commentId: mention.commentId.value,
        targetUserId: mention.targetUserId?.value ?? null,
        targetGrantId: mention.targetGrantId?.value ?? null,
      })),
    });
  }

  /**
   * @param commentIds - Comments, tasks and replies.
   * @returns Their mentions.
   * @throws {Error} Only on a storage failure.
   */
  async listForComments(commentIds: readonly ReviewCommentId[]): Promise<ReviewMention[]> {
    if (commentIds.length === 0) return [];
    const rows = await this.prisma.reviewMention.findMany({ where: { commentId: { in: commentIds.map((id) => id.value) } } });
    return rows.map((row) =>
      ReviewMention.create({
        id: ReviewMentionId.create(row.id),
        commentId: ReviewCommentId.create(row.commentId),
        targetUserId: row.targetUserId === null ? null : UserId.create(row.targetUserId),
        targetGrantId: row.targetGrantId === null ? null : AgentGrantId.create(row.targetGrantId),
      }),
    );
  }
}
