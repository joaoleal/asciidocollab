import { DomainError } from '../domain-error';
import type { AgentRefusal } from '../../value-objects/agent/agent-refusal';

/**
 * Returned when an agent request is refused by an authorization rule, a quota or a limit. The agent
 * interface answers it from the carried refusal: a `not_in_grant` refusal exactly as a missing
 * resource, every other one with its reason.
 */
export class AgentRefusedError extends DomainError {
  readonly name = 'AgentRefusedError';

  /**
   * @param refusal - Why the request was refused, with the detail the agent may show its user.
   */
  constructor(public readonly refusal: AgentRefusal) {
    super(refusal.detail);
  }
}
