import type { AgentGrantState } from '@asciidocollab/primitives';
import { AUDIT_AGENT_DISCONNECTED_BY_OWNER, AUDIT_AGENT_GRANT_NARROWED } from '../../audit-actions';
import type { AgentGrant } from '../../entities/agent/agent-grant';
import { AgentGrantNotFoundError } from '../../errors/agent/agent-grant-not-found';
import { PermissionDeniedError } from '../../errors/common/permission-denied';
import { ProjectNotFoundError } from '../../errors/project/project-not-found';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { AgentGrantRepository } from '../../ports/agent/agent-grant.repository';
import type { ProjectEventPublisher } from '../../ports/events/project-event-publisher';
import type { StreamRegistry } from '../../ports/events/stream-registry';
import type { Logger } from '../../ports/observability/logger';
import type { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import type { ProjectRepository } from '../../ports/project/project.repository';
import type { Clock } from '../../ports/time/clock';
import type { UserRepository } from '../../ports/user/user.repository';
import type { EndAgentGrant } from '../../services/end-agent-grant';
import type { RequestContext } from '../../types/request-context';
import type { Result } from '../../types/result';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { recordAuditSuccess, recordAuthorizationDenial } from '../audit-recording';
import type { NotifyUsersUseCase } from '../notifications/notify-users';
import { AGENT_PAGE_MAX } from './list-granted-projects';

/** The resource type recorded when a project's agent list or disconnection is refused. */
const RESOURCE = 'ProjectAgents';

/** The stores and services a project's agent list and disconnection use. */
export interface ProjectAgentsDependencies {
  /** Projects, to tell a missing one apart and for the name in a notice. */
  readonly projects: Pick<ProjectRepository, 'findById'>;
  /** Memberships: who may see the list and who is an owner. */
  readonly members: Pick<ProjectMemberRepository, 'findByCompositeKey'>;
  /** Grants. */
  readonly grants: Pick<AgentGrantRepository, 'findById' | 'listLiveForProject' | 'change'>;
  /** Agent names. */
  readonly clients: Pick<AgentClientRepository, 'findById'>;
  /** The names of the people who connected agents, and of the owner in a notice. */
  readonly users: Pick<UserRepository, 'findById'>;
  /** Open agent streams, closed on the project when an agent is disconnected from it. */
  readonly streams: Pick<StreamRegistry, 'close'>;
  /** Tells the people in the project that an agent left it. */
  readonly events: ProjectEventPublisher;
  /** Finishes a grant left with no project: tokens, streams, notice and audit. */
  readonly endAgentGrant: Pick<EndAgentGrant, 'settleRevoked'>;
  /** The notification centre. */
  readonly notifyUsers: Pick<NotifyUsersUseCase, 'execute'>;
  /** The audit log. */
  readonly auditLogs: AuditLogRepository;
  /** The time of a disconnection. */
  readonly clock: Clock;
  /** Sink for a notice or audit that could not be written. */
  readonly logger?: Logger;
}

/** What a viewer of the list may do with one connected agent. */
export type ProjectAgentAction = 'disconnect';

/** One agent connected to the project, as the project's agent list shows it. */
export interface ProjectAgentRow {
  /** The grant. */
  readonly grant: AgentGrant;
  /** The agent's registered name. */
  readonly agentName: string;
  /** The display name of the member who connected it. */
  readonly userName: string;
  /** Whether the viewer connected it. */
  readonly own: boolean;
  /** What the viewer may do with it: an owner with every agent, anyone else with their own. */
  readonly allowedActions: readonly ProjectAgentAction[];
}

/** What the project's agent list asks for. */
export interface ListProjectAgentsInput {
  /** The signed-in member. */
  readonly actorId: UserId;
  /** The project. */
  readonly projectId: ProjectId;
  /** Case-insensitive part of the agent's or the member's name; empty for all. */
  readonly query: string;
  /** Only grants in this state; null for active and paused alike. */
  readonly state: AgentGrantState | null;
  /** The last grant id of the previous page, or null. */
  readonly after: string | null;
  /** Page size, capped at the listing maximum. */
  readonly limit: number;
}

/** One page of the project's connected agents. */
export interface ProjectAgentPage {
  /** The rows on the page. */
  readonly items: readonly ProjectAgentRow[];
  /** How many match across every page. */
  readonly total: number;
  /** The id after which the next page starts, or null on the last page. */
  readonly next: string | null;
}

/**
 * Checks that the project exists and the actor is a member of it.
 *
 * @param dependencies - Projects and memberships.
 * @param projectId - The project the actor must belong to.
 * @param actorId - The signed-in user.
 * @returns The actor's role, or the error to answer.
 */
async function memberRole(
  dependencies: Pick<ProjectAgentsDependencies, 'projects' | 'members'>,
  projectId: ProjectId,
  actorId: UserId,
): Promise<Result<{ role: string; projectName: string }, ProjectNotFoundError | PermissionDeniedError>> {
  const project = await dependencies.projects.findById(projectId);
  if (project === null) return { success: false, error: new ProjectNotFoundError(projectId.value) };
  const member = await dependencies.members.findByCompositeKey(projectId, actorId);
  if (member === null) {
    return { success: false, error: new PermissionDeniedError('Permission denied', RESOURCE, projectId.value, 'not_a_member') };
  }
  return { success: true, value: { role: member.role.value, projectName: project.name.value } };
}

/**
 * Lists the agents connected to a project. Every member sees every agent (so nobody works beside an
 * agent they cannot see); actions are offered on the viewer's own agents, and on every agent to an owner.
 */
export class ListProjectAgentsUseCase {
  /**
   * @param dependencies - The stores the list reads.
   */
  constructor(private readonly dependencies: ProjectAgentsDependencies) {}

  /**
   * Lists one page, newest first.
   *
   * @param input - The member, the project, the search, the state filter and the page.
   * @returns The page, not found for a missing project, or a refusal for a non-member.
   * @throws {Error} Only on a storage failure.
   */
  async execute(input: ListProjectAgentsInput): Promise<Result<ProjectAgentPage, ProjectNotFoundError | PermissionDeniedError>> {
    const allowed = await memberRole(this.dependencies, input.projectId, input.actorId);
    if (!allowed.success) return allowed;
    const owner = allowed.value.role === 'owner';
    const needle = input.query.trim().toLowerCase();
    const rows: ProjectAgentRow[] = [];
    for (const grant of await this.dependencies.grants.listLiveForProject(input.projectId)) {
      if (input.state !== null && grant.state !== input.state) continue;
      const client = await this.dependencies.clients.findById(grant.agentClientId);
      const user = await this.dependencies.users.findById(grant.userId);
      const agentName = client?.name ?? '';
      const userName = user?.displayName ?? '';
      if (needle !== '' && !`${agentName}\n${userName}`.toLowerCase().includes(needle)) continue;
      const own = grant.userId.equals(input.actorId);
      rows.push({ grant, agentName, userName, own, allowedActions: owner || own ? ['disconnect'] : [] });
    }
    const size = Math.max(1, Math.min(input.limit, AGENT_PAGE_MAX));
    const start = input.after === null ? 0 : rows.findIndex((row) => row.grant.id.value === input.after) + 1;
    const items = rows.slice(start, start + size);
    const last = items.at(-1);
    const next = start + size < rows.length && last !== undefined ? last.grant.id.value : null;
    return { success: true, value: { items, total: rows.length, next } };
  }
}

/** Who disconnects which agent from which project. */
export interface DisconnectAgentFromProjectCommand {
  /** The signed-in owner, or the grant's user. */
  readonly actorId: UserId;
  /** The project the agent leaves. */
  readonly projectId: ProjectId;
  /** The grant that loses the project. */
  readonly grantId: AgentGrantId;
  /** Request origin, recorded in the audit. */
  readonly context?: RequestContext;
}

/**
 * Takes one project out of a grant: an owner disconnecting someone's agent from the project, or the
 * grant's user narrowing it. The grant's other projects stay; its streams on this project close at
 * once; a grant left with no project is revoked. The member is told when an owner did it.
 */
export class DisconnectAgentFromProjectUseCase {
  /**
   * @param dependencies - The stores and services the disconnection touches.
   */
  constructor(private readonly dependencies: ProjectAgentsDependencies) {}

  /**
   * Disconnects the agent.
   *
   * @param command - The actor, the project and the grant.
   * @returns The grant as now stored, not found for a missing project or a grant not connected to it,
   *   or a refusal for anyone but an owner or the grant's user.
   * @throws {Error} Only on a storage failure.
   */
  async execute(
    command: DisconnectAgentFromProjectCommand,
  ): Promise<Result<AgentGrant, ProjectNotFoundError | PermissionDeniedError | AgentGrantNotFoundError>> {
    const { grants, auditLogs, clock, logger } = this.dependencies;
    const { actorId, projectId, grantId, context } = command;
    const allowed = await memberRole(this.dependencies, projectId, actorId);
    if (!allowed.success) return allowed;
    const grant = await grants.findById(grantId);
    if (grant === null || grant.state === 'REVOKED' || !grant.coversProject(projectId)) {
      return { success: false, error: new AgentGrantNotFoundError() };
    }
    const own = grant.userId.equals(actorId);
    if (!own && allowed.value.role !== 'owner') {
      await recordAuthorizationDenial(
        auditLogs,
        { actorId, projectId, resourceType: 'AgentGrant', resourceId: grantId.value, reason: 'insufficient_role', context },
        logger,
      );
      return { success: false, error: new PermissionDeniedError('Permission denied', 'AgentGrant', grantId.value, 'not_owner') };
    }
    const reason = own ? 'USER_NARROWED' : 'OWNER_DISCONNECTED';
    const now = clock.now();
    const changed = await grants.change(grantId, (stored) => stored.removeProject(projectId, reason, now));
    if (changed === null) return { success: false, error: new AgentGrantNotFoundError() };
    this.dependencies.streams.close({ kind: 'grantInProject', grantId, projectId }, own ? 'grant_state' : 'role');
    this.dependencies.events.publish(projectId, { type: 'agents-changed' });
    await recordAuditSuccess(
      auditLogs,
      {
        actorId,
        projectId,
        action: own ? AUDIT_AGENT_GRANT_NARROWED : AUDIT_AGENT_DISCONNECTED_BY_OWNER,
        resourceType: 'AgentGrant',
        resourceId: grantId.value,
        metadata: { reason, userId: grant.userId.value, agentClientId: grant.agentClientId.value },
        context,
      },
      logger,
    );
    if (!own) await this.notifyMember(changed, allowed.value.projectName, actorId);
    if (changed.state === 'REVOKED') await this.dependencies.endAgentGrant.settleRevoked([changed], { actorId, context });
    return { success: true, value: changed };
  }

  /**
   * Tells the grant's user that an owner disconnected their agent.
   *
   * @param grant - The grant that lost the project.
   * @param projectName - The project's name.
   * @param ownerId - The owner who disconnected it.
   */
  private async notifyMember(grant: AgentGrant, projectName: string, ownerId: UserId): Promise<void> {
    const client = await this.dependencies.clients.findById(grant.agentClientId);
    const owner = await this.dependencies.users.findById(ownerId);
    const agentName = client?.name ?? 'An agent';
    const ownerName = owner?.displayName ?? 'An owner';
    const result = await this.dependencies.notifyUsers.execute({
      recipientIds: [grant.userId],
      projectId: null,
      subject: { type: 'AgentGrant', id: grant.id.value },
      content: { kind: 'AGENT_DISCONNECTED_BY_OWNER', agentName, projectName, ownerName },
    });
    if (!result.success) this.dependencies.logger?.warn('could not notify about a disconnected agent', { error: result.error.name });
  }
}
