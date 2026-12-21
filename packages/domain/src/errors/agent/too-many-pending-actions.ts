import { AgentRefusal } from '../../value-objects/agent/agent-refusal';
import { AgentRefusedError } from './agent-refused';

/**
 * Returned when an agent asks for approval while as many of its requests wait as one agent may have.
 * Nothing was stored; it can ask again once somebody decided one or one expired.
 */
export class TooManyPendingActionsError extends AgentRefusedError {
  /**
   * @param limit - How many may wait at once.
   */
  constructor(limit: number) {
    super(AgentRefusal.create('limit', `${limit} of this agent's requests wait for a person's decision, the most it may have. Ask again once some are decided.`));
  }
}
