import type { AgentRefusal } from '../../value-objects/agent/agent-refusal';
import type { AgentClientId } from '../../value-objects/ids/agent-client-id';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import { AgentRefusedError } from './agent-refused';

/**
 * Returned when a request proved whose it is and is refused all the same: the grant is paused, its
 * client is not approved, or agents are off on the instance. Names the grant and client, so the
 * request still counts against their rate limits.
 */
export class AgentRequestRefusedError extends AgentRefusedError {
  /**
   * @param refusal - Why the request was refused, with the detail the agent may show its user.
   * @param grantId - The grant the request's token was issued under.
   * @param clientId - The client the grant belongs to.
   */
  constructor(
    refusal: AgentRefusal,
    public readonly grantId: AgentGrantId,
    public readonly clientId: AgentClientId,
  ) {
    super(refusal);
  }
}
