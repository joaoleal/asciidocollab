import { DomainError } from '../domain-error';

/**
 * Returned when a write reached the live side but its answer did not come back, so it may or may not
 * have landed. The caller must re-read before trying again; it never assumes either outcome.
 */
export class ApplyOutcomeUnknownError extends DomainError {
  readonly name = 'ApplyOutcomeUnknownError';

  /** Builds the error with the advice the caller is given. */
  constructor() {
    super('The change may or may not have been applied; re-read the document to find out');
  }
}
