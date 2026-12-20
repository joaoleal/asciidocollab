import { Uuid, validateUuid } from './uuid';

/**
 * Identifies one user's delegation to one agent client.
 */
export class AgentGrantId extends Uuid {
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
  static create(value: string): AgentGrantId {
    validateUuid(value, 'AgentGrantId');
    return new AgentGrantId(value);
  }
}
