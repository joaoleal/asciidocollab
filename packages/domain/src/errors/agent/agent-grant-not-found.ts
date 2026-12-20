import { DomainError } from '../domain-error';

/** Returned when a grant named by a person or a sweep does not exist (or is not theirs to see). */
export class AgentGrantNotFoundError extends DomainError {
  readonly name = 'AgentGrantNotFoundError';

  /** Builds the error without echoing the id the caller sent. */
  constructor() {
    super('Agent grant not found');
  }
}
