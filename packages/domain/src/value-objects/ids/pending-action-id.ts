import { Uuid, validateUuid } from './uuid';

/**
 * Identifies an agent action waiting for a project owner's decision.
 */
export class PendingActionId extends Uuid {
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
  static create(value: string): PendingActionId {
    validateUuid(value, 'PendingActionId');
    return new PendingActionId(value);
  }
}
