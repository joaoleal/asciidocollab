import { Uuid, validateUuid } from './uuid';

/**
 * Identifies the stretch of work an agent announced on some files of a project.
 */
export class AgentEditSessionId extends Uuid {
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
  static create(value: string): AgentEditSessionId {
    validateUuid(value, 'AgentEditSessionId');
    return new AgentEditSessionId(value);
  }
}
