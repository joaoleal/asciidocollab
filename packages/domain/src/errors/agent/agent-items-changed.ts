import { DomainError } from '../domain-error';

/**
 * Returned when a person declines everything an agent proposed but the list they were shown is not what
 * waits now: nothing is declined, and they are shown the current list.
 */
export class AgentItemsChangedError extends DomainError {
  readonly name = 'AgentItemsChangedError';

  /** Builds the refusal with the reason the person is shown. */
  constructor() {
    super('What this agent proposed changed since it was shown; review the list again');
  }
}
