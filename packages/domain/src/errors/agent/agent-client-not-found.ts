import { DomainError } from '../domain-error';

/** Returned when an administrator names an agent client that does not exist. */
export class AgentClientNotFoundError extends DomainError {
  readonly name = 'AgentClientNotFoundError';

  /** Builds the error without echoing the id the caller sent. */
  constructor() {
    super('Agent client not found');
  }
}
