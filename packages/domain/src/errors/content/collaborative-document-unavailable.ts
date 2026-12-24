import { DomainError } from '../domain-error';

/**
 * Returned when the live side could not be reached for a call that changes nothing, or refused a
 * write before running it: either way nothing happened and the caller may retry.
 */
export class CollaborativeDocumentUnavailableError extends DomainError {
  readonly name = 'CollaborativeDocumentUnavailableError';

  /** Builds the error saying the live side is unavailable. */
  constructor() {
    super('The live document service is unavailable');
  }
}
