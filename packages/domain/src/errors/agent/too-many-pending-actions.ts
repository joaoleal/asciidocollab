import type { WaitingLimits } from '../../ports/agent/pending-action.repository';
import { AgentRefusal } from '../../value-objects/agent/agent-refusal';
import { AgentRefusedError } from './agent-refused';

/**
 * Returned when an agent asks for approval while as many of its requests wait, or as much text, as one agent may have.
 * Nothing was stored; it can ask again once somebody decided one or one expired.
 */
export class TooManyPendingActionsError extends AgentRefusedError {
  /**
   * @param limits - How much may wait at once.
   */
  constructor({ count, bytes }: WaitingLimits) {
    super(
      AgentRefusal.create(
        'limit',
        `Too much of this agent's work waits for a person's decision: at most ${count} requests and ${bytes} bytes together. Ask again once some are decided.`,
      ),
    );
  }
}
