import { DomainError } from '../domain-error';

/**
 * Returned when an administrator approves, reinstates or removes an agent client that changed since they were shown it, or whose
 * number of live grants did: nothing happens, and they are shown the client again.
 */
export class AgentClientChangedError extends DomainError {
  readonly name = 'AgentClientChangedError';

  /** Builds the refusal with the reason the administrator is shown. */
  constructor() {
    super('The agent client changed since it was shown; review it again');
  }
}
