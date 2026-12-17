import { DomainError } from '../domain-error';

/**
 * Raised when the complete list of uncommitted changes cannot be established right now, because
 * recent edits have not reached the working tree yet. A destructive action refuses rather than
 * present, or act on, a list that may be missing something.
 */
export class ChangesNotSettledError extends DomainError {
  readonly name = 'ChangesNotSettledError';

  /** Builds the refusal with the fixed message the caller is shown. */
  constructor() {
    super('Recent changes are still being saved, so the list of changes is not complete yet');
  }
}
