import { DomainError } from '../domain-error';

/**
 * Returned when a user asks to revoke every agent grant but the grants they were shown are not the ones
 * they hold now: nothing is revoked, and they are shown the current list.
 */
export class AgentGrantsChangedError extends DomainError {
  readonly name = 'AgentGrantsChangedError';

  /** Builds the refusal with the reason the user is shown. */
  constructor() {
    super('Your connected agents changed since they were shown; review the list again');
  }
}
