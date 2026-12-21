import type { ReviewCommentId, ReviewMention, ReviewMentionRepository } from '../../../src';
import type { InMemoryReviewCommentRepository } from './in-memory-review-comment.repository';

/** In-memory `ReviewMentionRepository` over the comments the mentions are in, with which they go. */
export class InMemoryReviewMentionRepository implements ReviewMentionRepository {
  private readonly storage = new Map<string, ReviewMention>();

  constructor(private readonly comments: InMemoryReviewCommentRepository) {}

  async saveMany(mentions: readonly ReviewMention[]): Promise<void> {
    for (const mention of mentions) this.storage.set(mention.id.value, mention);
  }

  async listForComments(commentIds: readonly ReviewCommentId[]): Promise<ReviewMention[]> {
    const wanted = new Set(commentIds.map((id) => id.value));
    return [...this.storage.values()].filter(({ commentId }) => wanted.has(commentId.value) && this.comments.threadOf(commentId) !== null);
  }
}
