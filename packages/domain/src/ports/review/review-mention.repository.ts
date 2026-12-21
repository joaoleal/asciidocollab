import type { ReviewMention } from '../../entities/review-mention';
import type { ReviewCommentId } from '../../value-objects/ids/review-comment-id';

/** Persistence for whom comments mention. A mention goes with its comment, and with whom it names. */
export interface ReviewMentionRepository {
  /**
   * Stores the mentions of a comment that is already stored.
   *
   * @param mentions - Everyone the comment names; empty for nobody.
   * @returns Resolves once stored.
   * @throws {Error} Only on a storage failure.
   */
  saveMany(mentions: readonly ReviewMention[]): Promise<void>;

  /**
   * Lists the mentions in some comments.
   *
   * @param commentIds - Comments, tasks and replies.
   * @returns Their mentions, in no particular order.
   * @throws {Error} Only on a storage failure.
   */
  listForComments(commentIds: readonly ReviewCommentId[]): Promise<ReviewMention[]>;
}
