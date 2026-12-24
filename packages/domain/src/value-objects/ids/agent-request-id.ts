import { Uuid, validateUuid } from './uuid';

/**
 * Identifies one time a member asked an agent for work.
 */
export class AgentRequestId extends Uuid {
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
  static create(value: string): AgentRequestId {
    validateUuid(value, 'AgentRequestId');
    return new AgentRequestId(value);
  }
}
