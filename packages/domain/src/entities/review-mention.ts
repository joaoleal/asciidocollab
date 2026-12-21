import { ValidationError } from '../errors/common/validation-error';
import type { AgentGrantId } from '../value-objects/ids/agent-grant-id';
import type { ReviewCommentId } from '../value-objects/ids/review-comment-id';
import type { ReviewMentionId } from '../value-objects/ids/review-mention-id';
import type { UserId } from '../value-objects/ids/user-id';

/** The fields a mention is created or loaded from. */
export interface ReviewMentionData {
  /** Identifier of the mention. */
  readonly id: ReviewMentionId;
  /** The comment, task or reply it is in. */
  readonly commentId: ReviewCommentId;
  /** The member it names, or null. */
  readonly targetUserId: UserId | null;
  /** The grant of the agent it names, or null. */
  readonly targetGrantId: AgentGrantId | null;
}

/**
 * Somebody named in a comment. The comment's text stays plain: whom a name in it means is stored here,
 * so a display name can never pass for another person or for an agent.
 *
 * @invariant Exactly one of `targetUserId` and `targetGrantId` is set.
 */
export class ReviewMention {
  private constructor(
    /** Identifier of the mention. */
    public readonly id: ReviewMentionId,
    /** The comment, task or reply it is in. */
    public readonly commentId: ReviewCommentId,
    /** The member it names, or null. */
    public readonly targetUserId: UserId | null,
    /** The grant of the agent it names, or null. */
    public readonly targetGrantId: AgentGrantId | null,
  ) {}

  /**
   * Validates the fields, both for a new mention and when loading a stored one.
   *
   * @param data - Where the mention is and whom it names.
   * @returns The validated mention.
   * @throws {ValidationError} Unless it names exactly one member or agent.
   */
  static create(data: ReviewMentionData): ReviewMention {
    if ((data.targetUserId === null) === (data.targetGrantId === null)) {
      throw new ValidationError('A mention names exactly one member or agent');
    }
    return new ReviewMention(data.id, data.commentId, data.targetUserId, data.targetGrantId);
  }
}
