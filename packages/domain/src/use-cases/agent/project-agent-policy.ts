import { AUDIT_AGENT_PENDING_ACTION_CANCELLED, AUDIT_AGENT_POLICY_CHANGED } from '../../audit-actions';
import { ProjectAgentPolicy } from '../../entities/agent/project-agent-policy';
import type { ProjectAgentPolicyChange } from '../../entities/agent/project-agent-policy';
import { AgentPolicyNeedsGitError } from '../../errors/agent/agent-policy-needs-git';
import { PermissionDeniedError } from '../../errors/common/permission-denied';
import { ProjectNotFoundError } from '../../errors/project/project-not-found';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { PendingActionRepository } from '../../ports/agent/pending-action.repository';
import type { ProjectAgentPolicyRepository } from '../../ports/agent/project-agent-policy.repository';
import type { ProjectEventPublisher } from '../../ports/events/project-event-publisher';
import type { Logger } from '../../ports/observability/logger';
import type { GitRepositoryRepository } from '../../ports/project/git-repository.repository';
import type { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import type { ProjectRepository } from '../../ports/project/project.repository';
import type { Clock } from '../../ports/time/clock';
import type { UserRepository } from '../../ports/user/user.repository';
import type { InstanceAgentSettings } from '../../services/instance-agent-settings';
import type { RequestContext } from '../../types/request-context';
import type { Result } from '../../types/result';
import type { StopAgentWork } from '../../services/stop-agent-work';
import type { AgentClientId } from '../../value-objects/ids/agent-client-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { recordAuditSuccess, recordAuthorizationDenial } from '../audit-recording';
import type { NotifyUsersUseCase } from '../notifications/notify-users';
import { announcePendingAction } from './pending-action-events';

/** The resource type recorded on the policy's audit entries. */
const POLICY_RESOURCE = 'ProjectAgentPolicy';

/** A project's policy as members see it, with whether the review-free choices can apply. */
export interface ProjectAgentPolicyView {
  /** The stored policy, or the default when the owners never chose one. */
  readonly policy: ProjectAgentPolicy;
  /** Whether the project has a git repository, without which review-free choices are off. */
  readonly gitConnected: boolean;
}

/** The stores and services the policy use cases read and change. */
export interface ProjectAgentPolicyDependencies {
  /** Projects, to tell a missing one apart and for its name in notices. */
  readonly projects: Pick<ProjectRepository, 'findById'>;
  /** Memberships: who may read, who may change, who is told. */
  readonly members: Pick<ProjectMemberRepository, 'findByCompositeKey' | 'findByProjectId'>;
  /** The stored policies. */
  readonly policies: ProjectAgentPolicyRepository;
  /** Git links, which the review-free choices need. */
  readonly gitRepositories: Pick<GitRepositoryRepository, 'findByProjectId'>;
  /** The instance thresholds a default policy starts from. */
  readonly settings: Pick<InstanceAgentSettings, 'defaults'>;
  /** Pending agent actions, cancelled when the project goes disabled. */
  readonly pendingActions: Pick<PendingActionRepository, 'cancelPendingForProject'>;
  /** What agents have open, ended when the project goes disabled. */
  readonly work: Pick<StopAgentWork, 'stop'>;
  /** Tells the project's browsers and agents the policy changed. */
  readonly events: ProjectEventPublisher;
  /** The notification centre. */
  readonly notifyUsers: Pick<NotifyUsersUseCase, 'execute'>;
  /** The owner's name in the notice. */
  readonly users: Pick<UserRepository, 'findById'>;
  /** The audit log. */
  readonly auditLogs: AuditLogRepository;
  /** The time of the change. */
  readonly clock: Clock;
  /** Sink for a notice or audit that could not be written after the change. */
  readonly logger?: Logger;
}

/**
 * Reads a project's policy, or its default, with the git link.
 *
 * @param dependencies - The policy, settings and git stores.
 * @param projectId - The project whose policy is read.
 * @returns The stored or default policy, with whether a git repository is linked.
 */
async function readPolicy(
  dependencies: Pick<ProjectAgentPolicyDependencies, 'policies' | 'settings' | 'gitRepositories'>,
  projectId: ProjectId,
): Promise<ProjectAgentPolicyView> {
  const stored = await dependencies.policies.findByProject(projectId);
  const policy = stored ?? ProjectAgentPolicy.defaultFor(projectId, await dependencies.settings.defaults());
  const gitConnected = (await dependencies.gitRepositories.findByProjectId(projectId)) !== null;
  return { policy, gitConnected };
}

/** Reads a project's agent policy; every member may, since the header shows it to everyone. */
export class GetAgentPolicyUseCase {
  /**
   * @param dependencies - The stores the read touches.
   */
  constructor(private readonly dependencies: ProjectAgentPolicyDependencies) {}

  /**
   * Reads the policy.
   *
   * @param actorId - The signed-in member.
   * @param projectId - The project whose policy is read.
   * @returns The policy and the git link, not found for a missing project, or a refusal for a
   *   non-member.
   * @throws {Error} Only on a storage failure.
   */
  async execute(
    actorId: UserId,
    projectId: ProjectId,
  ): Promise<Result<ProjectAgentPolicyView, ProjectNotFoundError | PermissionDeniedError>> {
    if ((await this.dependencies.projects.findById(projectId)) === null) {
      return { success: false, error: new ProjectNotFoundError(projectId.value) };
    }
    if ((await this.dependencies.members.findByCompositeKey(projectId, actorId)) === null) {
      return { success: false, error: new PermissionDeniedError('Permission denied', POLICY_RESOURCE, projectId.value, 'not_a_member') };
    }
    return { success: true, value: await readPolicy(this.dependencies, projectId) };
  }
}

/** An agent an owner may let into a project. */
export interface ConnectableAgent {
  /** Its registration, as the policy lists it. */
  readonly id: AgentClientId;
  /** The name it registered. */
  readonly name: string;
}

/** The stores the list of agents to choose from uses. */
export interface ListConnectableAgentsDependencies extends Pick<ProjectAgentPolicyDependencies, 'projects' | 'members'> {
  /** The agents registered on the instance. */
  readonly clients: Pick<AgentClientRepository, 'listAll'>;
}

/** Lists the agents an administrator approved, for an owner who chooses which of them may connect to a project. */
export class ListConnectableAgentsUseCase {
  /**
   * @param dependencies - The stores the list uses.
   */
  constructor(private readonly dependencies: ListConnectableAgentsDependencies) {}

  /**
   * Lists them.
   *
   * @param actorId - The signed-in owner.
   * @param projectId - The project they choose for.
   * @returns The approved agents by name, not found for a missing project, or a refusal for anyone but
   *   an owner.
   * @throws {Error} Only on a storage failure.
   */
  async execute(actorId: UserId, projectId: ProjectId): Promise<Result<ConnectableAgent[], ProjectNotFoundError | PermissionDeniedError>> {
    const { projects, members, clients } = this.dependencies;
    if ((await projects.findById(projectId)) === null) return { success: false, error: new ProjectNotFoundError(projectId.value) };
    const member = await members.findByCompositeKey(projectId, actorId);
    if (member?.role.value !== 'owner') {
      return { success: false, error: new PermissionDeniedError('Permission denied', POLICY_RESOURCE, projectId.value, 'not_owner') };
    }
    const all = await clients.listAll();
    const approved = all.filter(({ state }) => state === 'APPROVED').map(({ id, name }) => ({ id, name }));
    return { success: true, value: approved.toSorted((a, b) => a.name.localeCompare(b.name)) };
  }
}

/** An owner's change to the project's agent policy. */
export interface UpdateAgentPolicyCommand {
  /** The signed-in owner. */
  readonly actorId: UserId;
  /** The project. */
  readonly projectId: ProjectId;
  /** The choices to change; omitted ones stay. */
  readonly change: ProjectAgentPolicyChange;
  /** Request origin, recorded in the audit. */
  readonly context?: RequestContext;
}

/**
 * Changes a project's agent policy. Only an owner may, from a browser session. Choices that apply
 * changes without review need a git repository; the change takes effect on the agents' next request.
 * Every other member is notified. Switching to disabled also closes the project's agent streams at
 * once and cancels its waiting agent actions, while every grant stays.
 */
export class UpdateAgentPolicyUseCase {
  /**
   * @param dependencies - The stores and services the change touches.
   */
  constructor(private readonly dependencies: ProjectAgentPolicyDependencies) {}

  /**
   * Applies the change.
   *
   * @param command - The owner, the project, the change and the request origin.
   * @returns The policy now in force, not found for a missing project, a refusal for anyone but an
   *   owner, or `AgentPolicyNeedsGitError` for a review-free choice without a git repository.
   * @throws {ValidationError} If a changed value is out of range.
   * @throws {Error} Only on a storage failure otherwise.
   */
  async execute(
    command: UpdateAgentPolicyCommand,
  ): Promise<Result<ProjectAgentPolicyView, ProjectNotFoundError | PermissionDeniedError | AgentPolicyNeedsGitError>> {
    const { projects, members, policies, auditLogs, clock, logger } = this.dependencies;
    const { actorId, projectId, context } = command;
    const project = await projects.findById(projectId);
    if (project === null) return { success: false, error: new ProjectNotFoundError(projectId.value) };
    const member = await members.findByCompositeKey(projectId, actorId);
    if (member?.role.value !== 'owner') {
      await recordAuthorizationDenial(
        auditLogs,
        {
          actorId,
          projectId,
          resourceType: POLICY_RESOURCE,
          resourceId: projectId.value,
          reason: member === null ? 'not_a_project_member' : 'insufficient_role',
          context,
        },
        logger,
      );
      return { success: false, error: new PermissionDeniedError('Permission denied', POLICY_RESOURCE, projectId.value, 'not_owner') };
    }
    const { policy: current, gitConnected } = await readPolicy(this.dependencies, projectId);
    let policy: ProjectAgentPolicy;
    let from = current.mode;
    try {
      // Changed from what is stored at that moment: another owner may have changed another choice since the read.
      const { after } = await policies.change(projectId, (stored) => {
        const base = stored ?? current;
        from = base.mode;
        return base.change(command.change, { gitConnected, by: actorId, at: clock.now() });
      });
      policy = after;
    } catch (error) {
      if (error instanceof AgentPolicyNeedsGitError) return { success: false, error };
      throw error;
    }
    if (policy.mode === 'DISABLED') await this.stopAgents(projectId, actorId, context);
    this.dependencies.events.publish(projectId, { type: 'agent-policy-changed' });
    await recordAuditSuccess(
      auditLogs,
      {
        actorId,
        projectId,
        action: AUDIT_AGENT_POLICY_CHANGED,
        resourceType: POLICY_RESOURCE,
        resourceId: projectId.value,
        metadata: { from, to: policy.mode, changed: Object.keys(command.change) },
        context,
      },
      logger,
    );
    await this.notifyMembers(projectId, project.name.value, actorId, policy);
    return { success: true, value: { policy, gitConnected } };
  }

  /**
   * Ends the open streams and edit sessions of the project's agents and cancels its waiting agent actions, auditing and announcing
   * each cancellation.
   *
   * @param projectId - The project that went disabled.
   * @param actorId - The owner who disabled it.
   * @param context - Request origin, for the audit.
   */
  private async stopAgents(projectId: ProjectId, actorId: UserId, context: RequestContext | undefined): Promise<void> {
    await this.dependencies.work.stop({ kind: 'project', projectId }, 'project_policy');
    const cancelled = await this.dependencies.pendingActions.cancelPendingForProject(projectId);
    for (const action of cancelled) {
      announcePendingAction(this.dependencies.events, action);
      await recordAuditSuccess(
        this.dependencies.auditLogs,
        {
          actorId,
          projectId,
          action: AUDIT_AGENT_PENDING_ACTION_CANCELLED,
          resourceType: 'PendingAction',
          resourceId: action.id.value,
          metadata: { reason: 'project_disabled', request: action.summary, grantId: action.grantId.value },
          context,
        },
        this.dependencies.logger,
      );
    }
  }

  /**
   * Tells every other member of the project what the policy is now.
   *
   * @param projectId - The project whose members are told.
   * @param projectName - Its name, for the notice.
   * @param actorId - The owner who changed it, who is not told.
   * @param policy - The policy now in force.
   */
  private async notifyMembers(projectId: ProjectId, projectName: string, actorId: UserId, policy: ProjectAgentPolicy): Promise<void> {
    const projectMembers = await this.dependencies.members.findByProjectId(projectId);
    const recipients = projectMembers
      .map((member) => member.userId)
      .filter((userId) => !userId.equals(actorId));
    if (recipients.length === 0) return;
    const owner = await this.dependencies.users.findById(actorId);
    const result = await this.dependencies.notifyUsers.execute({
      recipientIds: recipients,
      projectId,
      subject: { type: 'Project', id: projectId.value },
      content: {
        kind: 'PROJECT_AGENT_POLICY_CHANGED',
        projectName,
        changedByName: owner?.displayName ?? 'An owner',
        mode: policy.mode,
      },
    });
    if (!result.success) this.dependencies.logger?.warn('could not notify members of an agent policy change', { error: result.error.name });
  }
}
