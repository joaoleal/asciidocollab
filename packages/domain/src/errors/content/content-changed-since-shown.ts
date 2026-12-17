import { DomainError } from '../domain-error';

/**
 * Raised when an action that replaces a file's text was confirmed against a text the file no longer
 * holds: somebody typed in between, and replacing now would destroy what the person confirming never saw.
 */
export class ContentChangedSinceShownError extends DomainError {
  readonly name = 'ContentChangedSinceShownError';

  /** Creates the error with a message that tells the person to look again. */
  constructor() {
    super('The file changed after it was shown; look at the comparison again');
  }
}
