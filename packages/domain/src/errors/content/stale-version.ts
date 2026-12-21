import { DomainError } from '../domain-error';

/**
 * Returned when a change was made against a version so old that nobody can tell what happened since.
 * Nothing was changed; the caller reads the file again.
 */
export class StaleVersionError extends DomainError {
  readonly name = 'StaleVersionError';

  /**
   * @param currentVersion - The version the file is at now.
   */
  constructor(public readonly currentVersion: number) {
    super('The file has moved on from the version the change was made against');
  }
}
