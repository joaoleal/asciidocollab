import { Uuid, validateUuid } from './uuid';

/**
 * Identifies one mention of a member or an agent in a comment.
 */
export class ReviewMentionId extends Uuid {
  private constructor(value: string) {
    super(value);
  }

  /**
   * Validates the UUID and wraps it.
   *
   * @param value - A UUID v4 string.
   * @returns The identifier wrapping `value`.
   * @throws {ValidationError} If the value is not a valid UUID v4.
   */
  static create(value: string): ReviewMentionId {
    validateUuid(value, 'ReviewMentionId');
    return new ReviewMentionId(value);
  }
}
