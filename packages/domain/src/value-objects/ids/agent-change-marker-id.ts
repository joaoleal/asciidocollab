import { Uuid, validateUuid } from './uuid';

/**
 * Identifies a mark on text an agent changed directly.
 */
export class AgentChangeMarkerId extends Uuid {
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
  static create(value: string): AgentChangeMarkerId {
    validateUuid(value, 'AgentChangeMarkerId');
    return new AgentChangeMarkerId(value);
  }
}
