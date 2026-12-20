import { ProjectAgentPolicy } from '../../../src/entities/agent/project-agent-policy';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { ProjectAgentPolicyRepository } from '../../../src/ports/agent/project-agent-policy.repository';

/** In-memory `ProjectAgentPolicyRepository`, keyed by project id. */
export class InMemoryProjectAgentPolicyRepository implements ProjectAgentPolicyRepository {
  private readonly storage = new Map<string, ProjectAgentPolicy>();

  async findByProject(projectId: ProjectId): Promise<ProjectAgentPolicy | null> {
    return this.storage.get(projectId.value) ?? null;
  }

  async save(policy: ProjectAgentPolicy): Promise<void> {
    this.storage.set(policy.projectId.value, policy);
  }
}
