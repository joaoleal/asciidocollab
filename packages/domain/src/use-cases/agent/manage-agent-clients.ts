import { AUDIT_AGENT_CLIENT_APPROVED, AUDIT_AGENT_CLIENT_REINSTATED, AUDIT_AGENT_CLIENT_REMOVED, AUDIT_AGENT_CLIENT_SUSPENDED } from '../../audit-actions';
import type { AgentClient } from '../../entities/agent/agent-client';
import { AgentClientChangedError } from '../../errors/agent/agent-client-changed';
import { AgentClientNotFoundError } from '../../errors/agent/agent-client-not-found';
import { AgentStateTransitionError } from '../../errors/agent/agent-state-transition';
import type { PermissionDeniedError } from '../../errors/common/permission-denied';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { AgentGrantRepository } from '../../ports/agent/agent-grant.repository';
import type { ProjectEventPublisher } from '../../ports/events/project-event-publisher';
import type { Logger } from '../../ports/observability/logger';
import type { Clock } from '../../ports/time/clock';
import type { UserRepository } from '../../ports/user/user.repository';
import { announceAgentsChanged } from '../../services/announce-agents-changed';
import type { EndAgentGrant } from '../../services/end-agent-grant';
import type { Result } from '../../types/result';
import type { RequestContext } from '../../types/request-context';
import type { StopAgentWork } from '../../services/stop-agent-work';
import type { AgentClientId } from '../../value-objects/ids/agent-client-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { recordAuditSuccess } from '../audit-recording';
import { requireAdministrator } from './require-administrator';

/** The stores and services client administration touches. */
export interface ManageAgentClientsDependencies {
  /** Registered clients. */
  readonly clients: AgentClientRepository;
  /** Users, for the administrator flag. */
  readonly users: Pick<UserRepository, 'findById'>;
  /** Grants, counted and revoked on removal. */
  readonly grants: AgentGrantRepository;
  /** Ends every grant of a removed client. */
  readonly endAgentGrant: EndAgentGrant;
  /** What a client's agents have open, ended when it is suspended or removed. */
  readonly work: Pick<StopAgentWork, 'stop'>;
  /** Tells the projects of the client's grants that their active agents changed. */
  readonly events: ProjectEventPublisher;
  /** The audit log. */
  readonly auditLogs: AuditLogRepository;
  /** The time of the change. */
  readonly clock: Clock;
  /** Sink for an audit write that failed. */
  readonly logger?: Logger;
}

/** Who acts on a client, from where. */
export interface AgentClientAction {
  /** The signed-in user, who must be an instance administrator. */
  readonly actorId: UserId;
  /** The client's record id. */
  readonly agentClientId: AgentClientId;
  /** Request origin, for the audit. */
  readonly context?: RequestContext;
}

/** An approval or reinstatement of exactly what the administrator was shown. */
export interface ApproveAgentClientCommand extends AgentClientAction {
  /** The client's `updatedAt` as shown. */
  readonly updatedAt: Date;
}

/** A removal, carrying what the administrator was shown, so a change since refuses it. */
export interface RemoveAgentClientCommand extends ApproveAgentClientCommand {
  /** How many live grants the client had, as shown. */
  readonly grantCount: number;
}

type ClientChangeError = PermissionDeniedError | AgentClientNotFoundError | AgentStateTransitionError | AgentClientChangedError;

/**
 * Checks that the actor administers the instance, then loads a client, applies a state change and audits it; a
 * change the state does not allow is an error result, not an exception.
 *
 * @param deps - Users, clients, audit and clock.
 * @param action - Who acts on which client.
 * @param change - The entity transition.
 * @param auditAction - The audit action to record.
 * @returns The changed client, or why nothing changed.
 */
async function changeClient(
  deps: ManageAgentClientsDependencies,
  action: AgentClientAction,
  change: (client: AgentClient, at: Date) => AgentClient,
  auditAction: string,
): Promise<Result<AgentClient, ClientChangeError>> {
  const denied = await requireAdministrator(deps, action, { type: 'AgentClient', id: action.agentClientId.value });
  if (denied !== null) return { success: false, error: denied };
  let done: { before: AgentClient; after: AgentClient } | null;
  try {
    done = await deps.clients.change(action.agentClientId, (stored) => {
      if (stored.state === 'REMOVED') throw new AgentClientNotFoundError();
      return change(stored, deps.clock.now());
    });
  } catch (error) {
    if (error instanceof AgentStateTransitionError || error instanceof AgentClientNotFoundError || error instanceof AgentClientChangedError) {
      return { success: false, error };
    }
    throw error;
  }
  if (done === null) return { success: false, error: new AgentClientNotFoundError() };
  const { before, after: changed } = done;
  await recordAuditSuccess(
    deps.auditLogs,
    {
      actorId: action.actorId,
      projectId: null,
      action: auditAction,
      resourceType: 'AgentClient',
      resourceId: changed.id.value,
      metadata: { agentClientId: changed.id.value, name: changed.name, from: before.state, to: changed.state },
      ...(action.context === undefined ? {} : { context: action.context }),
    },
    deps.logger,
  );
  return { success: true, value: changed };
}

/**
 * Wraps a transition so that it applies only to the version the administrator was shown.
 *
 * @param updatedAt - The version shown.
 * @param change - The transition.
 * @returns The transition, refusing any other version.
 */
function asShown(updatedAt: Date, change: (client: AgentClient, at: Date) => AgentClient) {
  return (current: AgentClient, at: Date): AgentClient => {
    if (current.updatedAt.getTime() !== updatedAt.getTime()) throw new AgentClientChangedError();
    return change(current, at);
  };
}

/**
 * Approves a pending client as the administrator was shown it, so users can grant it access. A client that changed
 * since, or whose ID page was never read, is refused.
 */
export class ApproveAgentClientUseCase {
  /**
   * @param deps - Clients, grants, project events, audit and clock.
   */
  constructor(private readonly deps: ManageAgentClientsDependencies) {}

  /**
   * Approves the client.
   *
   * @param command - Who approves which client, and the version they were shown.
   * @returns The approved client, a refusal for anyone but an administrator, "not found", "changed since shown", or a transition error for a client that is not
   *   waiting or whose ID page was never read.
   * @throws {Error} Only on a storage failure.
   */
  async execute(command: ApproveAgentClientCommand): Promise<Result<AgentClient, ClientChangeError>> {
    const approve = asShown(command.updatedAt, (client, at) => client.approve(at));
    const result = await changeClient(this.deps, command, approve, AUDIT_AGENT_CLIENT_APPROVED);
    // A program sent back for approval by a review has grants, which work again now.
    if (result.success) announceAgentsChanged(this.deps.events, await this.deps.grants.listForClient(command.agentClientId));
    return result;
  }
}

/**
 * Lets a suspended client be used again as the administrator was shown it; its unrevoked grants apply once more. A
 * client that changed since is refused.
 */
export class ReinstateAgentClientUseCase {
  /**
   * @param deps - Clients, grants, project events, audit and clock.
   */
  constructor(private readonly deps: ManageAgentClientsDependencies) {}

  /**
   * Reinstates the client.
   *
   * @param command - Who reinstates which client, and the version they were shown.
   * @returns The approved client, a refusal for anyone but an administrator, "not found", "changed since shown", or a
   *   transition error for a client not suspended.
   * @throws {Error} Only on a storage failure.
   */
  async execute(command: ApproveAgentClientCommand): Promise<Result<AgentClient, ClientChangeError>> {
    const reinstate = asShown(command.updatedAt, (client, at) => client.reinstate(at));
    const result = await changeClient(this.deps, command, reinstate, AUDIT_AGENT_CLIENT_REINSTATED);
    if (result.success) announceAgentsChanged(this.deps.events, await this.deps.grants.listForClient(command.agentClientId));
    return result;
  }
}

/**
 * Suspends an approved client: its tokens stop working at once, its open streams close, and the projects
 * of its grants are told, so its agents leave the lists of active agents.
 */
export class SuspendAgentClientUseCase {
  /**
   * @param deps - Clients, grants, open work, audit and clock.
   */
  constructor(private readonly deps: ManageAgentClientsDependencies) {}

  /**
   * Suspends the client.
   *
   * @param action - Who suspends which client.
   * @returns The suspended client, a refusal for anyone but an administrator, "not found", or a transition error for a client not approved.
   * @throws {Error} Only on a storage failure.
   */
  async execute(action: AgentClientAction): Promise<Result<AgentClient, ClientChangeError>> {
    const result = await changeClient(this.deps, action, (client, at) => client.suspend(at), AUDIT_AGENT_CLIENT_SUSPENDED);
    if (!result.success) return result;
    await this.deps.work.stop({ kind: 'client', agentClientId: action.agentClientId }, 'client_not_allowed');
    announceAgentsChanged(this.deps.events, await this.deps.grants.listForClient(action.agentClientId));
    return result;
  }
}

/**
 * Removes a client for good and revokes every grant of it (`CLIENT_REMOVED`). The administrator confirms
 * the client as shown: when it changed since, or its live grant count differs, the removal is refused so
 * nobody destroys more than they saw.
 */
export class RemoveAgentClientUseCase {
  /**
   * @param deps - Clients, grants, revocation, open work, audit and clock.
   */
  constructor(private readonly deps: ManageAgentClientsDependencies) {}

  /**
   * Removes the client.
   *
   * @param command - Who removes which client, and what they were shown.
   * @returns The removed client, a refusal for anyone but an administrator, "not found", or "changed since shown".
   * @throws {Error} Only on a storage failure.
   */
  async execute(command: RemoveAgentClientCommand): Promise<Result<AgentClient, ClientChangeError>> {
    const denied = await requireAdministrator(this.deps, command, { type: 'AgentClient', id: command.agentClientId.value });
    if (denied !== null) return { success: false, error: denied };
    const client = await this.deps.clients.findById(command.agentClientId);
    if (client === null || client.state === 'REMOVED') return { success: false, error: new AgentClientNotFoundError() };
    const grants = await this.deps.grants.listForClient(client.id);
    if (client.updatedAt.getTime() !== command.updatedAt.getTime() || grants.length !== command.grantCount) {
      return { success: false, error: new AgentClientChangedError() };
    }
    const remove = asShown(command.updatedAt, (current, at) => current.remove(at));
    const removed = await changeClient(this.deps, command, remove, AUDIT_AGENT_CLIENT_REMOVED);
    if (!removed.success) return removed;
    await this.deps.work.stop({ kind: 'client', agentClientId: client.id }, 'client_not_allowed');
    const options = { actorId: command.actorId, ...(command.context === undefined ? {} : { context: command.context }) };
    // Every grant, including one made between the count and the removal: none may outlive the client.
    for (const grant of await this.deps.grants.listForClient(client.id)) {
      await this.deps.endAgentGrant.revoke(grant.id, 'CLIENT_REMOVED', options);
    }
    return removed;
  }
}
