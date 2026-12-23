import { DomainError } from '../domain-error';

/**
 * Returned when a whole-text save was made against a version of the text that is no longer the live one:
 * someone, an agent for instance, changed it since the saver loaded it. Nothing was saved; the saver
 * reads the text again.
 */
export class TextChangedError extends DomainError {
  readonly name = 'TextChangedError';

  /**
   * @param currentVersion - The version the live text is at now, as `sha256:<hex>`.
   */
  constructor(public readonly currentVersion: string) {
    super('The text changed since the version the save was made against; nothing was saved');
  }
}
