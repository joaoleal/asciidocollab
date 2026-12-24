import { Uuid, validateUuid } from './uuid';

/**
 * Identifies an in-app notice shown to one user.
 */
export class NotificationId extends Uuid {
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
  static create(value: string): NotificationId {
    validateUuid(value, 'NotificationId');
    return new NotificationId(value);
  }
}
