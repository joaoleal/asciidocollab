import { AUDIT_AGENT_GRANT_REQUESTERS_CHANGED } from '../../audit-actions';
import type { AgentGrant } from '../../entities/agent/agent-grant';
import { AgentGrantNotFoundError } from '../../errors/agent/agent-grant-not-found';
import type { AgentStateTransitionError } from '../../errors/agent/agent-state-transition';
import { changeAgentGrant } from '../../services/change-agent-grant';
import type { RequestContext } from '../../types/request-context';
import type { Result } from '../../types/result';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { recordAuditSuccess } from '../audit-recording';
import type { ChangeAgentAccessDependencies } from './change-agent-access';

/** The stores and services the switch touches. */
export type SetEditorRequestsDependencies = Pick<ChangeAgentAccessDependencies, 'grants' | 'events' | 'auditLogs' | 'clock' | 'logger'>;

/** Who may ask one of the user's agents for work. */
export interface SetEditorRequestsInput {
  /** The signed-in user. */
  readonly userId: UserId;
  /** The user's grant. */
  readonly grantId: AgentGrantId;
  /** Whether other editors of its projects may ask too. */
  readonly allowed: boolean;
  /** The request origin, for the audit. */
  readonly context?: RequestContext;
}

/**
 * Lets a user allow or refuse requests from other editors to one of their agents. It decides who
 * may ask, never what the agent may do, so it needs no password either way.
 */
export class SetEditorRequestsUseCase {
  /**
   * @param dependencies - The stores and services the switch touches.
   */
  constructor(private readonly dependencies: SetEditorRequestsDependencies) {}

  /**
   * Stores the choice. Requests other editors already made count again, or stop counting, with it.
   *
   * @param input - The user, the grant and the choice.
   * @returns The grant as now stored, not found for another user's grant, or a state error for a revoked one.
   * @throws {Error} Only on a storage failure.
   */
  async execute({ userId, grantId, allowed, context }: SetEditorRequestsInput): Promise<Result<AgentGrant, AgentGrantNotFoundError | AgentStateTransitionError>> {
    const { grants, events, auditLogs, clock, logger } = this.dependencies;
    const found = await grants.findById(grantId);
    if (found === null || !found.userId.equals(userId)) return { success: false, error: new AgentGrantNotFoundError() };
    const changed = await changeAgentGrant(grants, grantId, (stored) => stored.withEditorRequests(allowed, clock.now()));
    if (!changed.success) return changed;

    const grant = changed.value;
    for (const projectId of grant.liveProjectIds()) events.publish(projectId, { type: 'agents-changed' });
    await recordAuditSuccess(
      auditLogs,
      {
        actorId: userId,
        projectId: null,
        action: AUDIT_AGENT_GRANT_REQUESTERS_CHANGED,
        resourceType: 'AgentGrant',
        resourceId: grantId.value,
        metadata: { agentClientId: grant.agentClientId.value, allowRequestsFromEditors: allowed },
        context,
      },
      logger,
    );
    return { success: true, value: grant };
  }
}
