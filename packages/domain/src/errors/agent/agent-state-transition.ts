import { DomainError } from '../domain-error';

/**
 * Raised when an agent client, grant or pending action is asked to move to a state its current state
 * does not lead to, such as approving a removed client or resuming a revoked grant. The record is left
 * as it was.
 */
export class AgentStateTransitionError extends DomainError {
  readonly name = 'AgentStateTransitionError';

  /**
   * @param message - A safe description naming the record kind and both states.
   */
  constructor(message: string) {
    super(message);
  }
}
