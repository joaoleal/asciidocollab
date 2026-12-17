import { DomainError } from '../domain-error';

/**
 * Raised when a conflicted pull or branch switch could not be completed because files changed after they
 * were resolved, or new edits collide as well. Those files are unresolved again and nothing was applied:
 * the choices made were for content that no longer exists.
 */
export class ConflictsReopenedError extends DomainError {
  readonly name = 'ConflictsReopenedError';

  /** Builds the refusal with the fixed message the caller is shown. */
  constructor() {
    super('Files changed while the conflict was open, so some of them need to be resolved again');
  }
}
