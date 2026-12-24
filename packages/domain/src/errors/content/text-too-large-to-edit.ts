import { DomainError } from '../domain-error';

/**
 * Returned when a text file to create is larger than an editable text may be. It would be stored as a plain file nobody
 * can edit, which is not what creating a text file promises; an upload may store it that way. Nothing was stored.
 */
export class TextTooLargeToEditError extends DomainError {
  readonly name = 'TextTooLargeToEditError';

  /**
   * @param limitBytes - The most bytes an editable text of this format may have.
   */
  constructor(public readonly limitBytes: number) {
    super('Text exceeds the size that can be edited');
  }
}
