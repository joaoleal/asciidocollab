import type { AgentGrant } from '../entities/agent/agent-grant';
import { AgentGrantNotFoundError } from '../errors/agent/agent-grant-not-found';
import { AgentStateTransitionError } from '../errors/agent/agent-state-transition';
import type { AgentGrantRepository } from '../ports/agent/agent-grant.repository';
import type { Result } from '../types/result';
import type { AgentGrantId } from '../value-objects/ids/agent-grant-id';

/**
 * Changes a grant as currently stored, in one atomic step, and answers a refusal by its state as a result.
 *
 * @param grants - Where the change is applied.
 * @param grantId - Which grant changes.
 * @param apply - Computes the changed grant from the stored one.
 * @returns The grant as now stored, not found, or that its state does not allow the change.
 * @throws {Error} Any other failure of `apply`, or a storage failure.
 */
export async function changeAgentGrant(
  grants: Pick<AgentGrantRepository, 'change'>,
  grantId: AgentGrantId,
  apply: (stored: AgentGrant) => AgentGrant,
): Promise<Result<AgentGrant, AgentGrantNotFoundError | AgentStateTransitionError>> {
  try {
    const changed = await grants.change(grantId, apply);
    return changed === null ? { success: false, error: new AgentGrantNotFoundError() } : { success: true, value: changed };
  } catch (error) {
    if (error instanceof AgentStateTransitionError) return { success: false, error };
    throw error;
  }
}
