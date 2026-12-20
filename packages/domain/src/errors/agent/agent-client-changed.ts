import { DomainError } from '../domain-error';

/**
 * Returned when an administrator removes an agent client whose state or number of live grants changed
 * since they were shown it: nothing is removed, and they are shown the client again.
 */
export class AgentClientChangedError extends DomainError {
  readonly name = 'AgentClientChangedError';

  /** Builds the refusal with the reason the administrator is shown. */
  constructor() {
    super('The agent client changed since it was shown; review it again');
  }
}
