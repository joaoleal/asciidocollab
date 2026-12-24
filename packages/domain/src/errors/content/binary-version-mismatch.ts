import { DomainError } from '../domain-error';

/**
 * Returned when new bytes were sent for a binary file whose bytes changed since the sender read them.
 * Nothing was changed; the caller reads the file again.
 */
export class BinaryVersionMismatchError extends DomainError {
  readonly name = 'BinaryVersionMismatchError';

  /**
   * @param currentVersion - The file's version now, as `sha256:<hex>`.
   */
  constructor(public readonly currentVersion: string) {
    super('The file changed since the version the new bytes were sent against');
  }
}
