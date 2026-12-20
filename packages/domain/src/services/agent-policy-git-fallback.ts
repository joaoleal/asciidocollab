import type { AgentGrantRepository } from '../ports/agent/agent-grant.repository';
import type { ProjectAgentPolicyRepository } from '../ports/agent/project-agent-policy.repository';
import type { ProjectEventPublisher } from '../ports/events/project-event-publisher';
import type { Logger } from '../ports/observability/logger';
import type { ProjectRepository } from '../ports/project/project.repository';
import type { Clock } from '../ports/time/clock';
import type { NotifyUsersUseCase } from '../use-cases/notifications/notify-users';
import type { ProjectId } from '../value-objects/ids/project-id';
import type { UserId } from '../value-objects/ids/user-id';

/** The stores and services the fallback touches. */
export interface AgentPolicyGitFallbackDependencies {
  /** The stored policies. */
  readonly policies: ProjectAgentPolicyRepository;
  /** Grants, to find the members whose agents work in the project. */
  readonly grants: Pick<AgentGrantRepository, 'listLiveForProject'>;
  /** Projects, for the name in the notice. */
  readonly projects: Pick<ProjectRepository, 'findById'>;
  /** Tells the project's browsers and agents the policy changed. */
  readonly events: ProjectEventPublisher;
  /** The notification centre. */
  readonly notifyUsers: Pick<NotifyUsersUseCase, 'execute'>;
  /** The time of the reset. */
  readonly clock: Clock;
  /** Sink for a notice that could not be written. */
  readonly logger?: Logger;
}

/**
 * What happens to a project's agent policy when its git repository goes. Readers already treat the
 * review-free choices as off without a repository; this also stores the reviewed equivalents (direct
 * edits off, deletes and moves with approval), so reconnecting git does not silently turn them back
 * on, announces the change and tells the members whose agents work in the project.
 */
export class AgentPolicyGitFallback {
  /**
   * @param dependencies - Policies, grants, projects, events, notices and clock.
   */
  constructor(private readonly dependencies: AgentPolicyGitFallbackDependencies) {}

  /**
   * Resets the stored policy after the repository was disconnected. A policy without review-free
   * choices, or none stored, changes nothing and tells no one.
   *
   * @param projectId - The project that lost its repository.
   * @returns Whether the stored policy changed.
   * @throws {Error} Only on a storage failure while saving the policy.
   */
  async afterDisconnect(projectId: ProjectId): Promise<boolean> {
    const { policies, grants, projects, events, notifyUsers, clock, logger } = this.dependencies;
    const stored = await policies.findByProject(projectId);
    if (stored === null) return false;
    const reset = stored.resetForNoGit(clock.now());
    if (reset === stored) return false;
    await policies.save(reset);
    events.publish(projectId, { type: 'agent-policy-changed' });
    const recipients: UserId[] = [];
    for (const grant of await grants.listLiveForProject(projectId)) {
      if (!recipients.some((userId) => userId.equals(grant.userId))) recipients.push(grant.userId);
    }
    if (recipients.length === 0) return true;
    const project = await projects.findById(projectId);
    const result = await notifyUsers.execute({
      recipientIds: recipients,
      projectId,
      subject: { type: 'Project', id: projectId.value },
      content: { kind: 'AGENT_FALLBACK_NO_GIT', projectName: project?.name.value ?? '' },
    });
    if (!result.success) logger?.warn('could not notify about the agent policy fallback', { error: result.error.name });
    return true;
  }
}
