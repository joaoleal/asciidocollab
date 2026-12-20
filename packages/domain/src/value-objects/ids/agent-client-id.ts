import { Uuid, validateUuid } from './uuid';

/**
 * Identifies an agent application the instance allows; distinct from its public `clientId` string.
 */
export class AgentClientId extends Uuid {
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
  static create(value: string): AgentClientId {
    validateUuid(value, 'AgentClientId');
    return new AgentClientId(value);
  }
}
