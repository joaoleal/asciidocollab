import { Uuid, validateUuid } from './uuid';

/**
 * Identifies a titled group of suggestions that an agent sent together.
 */
export class ProposalId extends Uuid {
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
  static create(value: string): ProposalId {
    validateUuid(value, 'ProposalId');
    return new ProposalId(value);
  }
}
