import { Uuid, validateUuid } from './uuid';

/**
 * Identifies a binary file an agent sent for a suggestion or a pending action, before it is in the project.
 */
export class StagedAssetId extends Uuid {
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
  static create(value: string): StagedAssetId {
    validateUuid(value, 'StagedAssetId');
    return new StagedAssetId(value);
  }
}
