import { DomainError } from '../domain-error';

/** Returned when no action waits, or ever waited, under the id a person decided about in this project. */
export class PendingActionNotFoundError extends DomainError {
  readonly name = 'PendingActionNotFoundError';

  /** Builds the error without echoing the id the caller sent. */
  constructor() {
    super('Pending action not found');
  }
}
