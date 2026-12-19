import { DomainError } from '../domain-error';

/**
 * Raised when a discard or restore names a fingerprint that no longer describes the project: a file
 * was edited, added, deleted or committed after the user was shown what would be lost. Nothing was
 * changed — the user has to review the new list before anything may be thrown away.
 */
export class ChangesOutdatedError extends DomainError {
  readonly name = 'ChangesOutdatedError';

  /** Builds the refusal with the fixed message the caller is shown. */
  constructor() {
    super('The changes are no longer the ones that were reviewed');
  }
}
