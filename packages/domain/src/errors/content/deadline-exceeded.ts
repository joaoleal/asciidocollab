import { DomainError } from '../domain-error';

/**
 * Returned when the live side dropped a write whose deadline passed before it ran: nothing was
 * applied, so the caller may retry with a fresh deadline.
 */
export class DeadlineExceededError extends DomainError {
  readonly name = 'DeadlineExceededError';

  /** Builds the error saying nothing was applied. */
  constructor() {
    super('The change was not applied before its deadline; nothing was changed');
  }
}
