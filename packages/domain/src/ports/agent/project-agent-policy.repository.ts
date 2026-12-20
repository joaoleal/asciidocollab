import { ProjectAgentPolicy } from '../../entities/agent/project-agent-policy';
import { ProjectId } from '../../value-objects/ids/project-id';

/** Persistence for project owners' agent choices, one row per project at most. */
export interface ProjectAgentPolicyRepository {
  /**
   * Loads a project's stored policy.
   *
   * @param projectId - The project whose owners' choices are wanted.
   * @returns The stored policy, or null when no owner has saved one; a caller reads null as
   *   `ProjectAgentPolicy.defaultFor`.
   * @throws {Error} Only on a storage failure.
   */
  findByProject(projectId: ProjectId): Promise<ProjectAgentPolicy | null>;

  /**
   * Inserts the project's policy, or replaces the stored one.
   *
   * @param policy - The policy as it should now be stored.
   * @returns Resolves once stored.
   * @throws {Error} Only on a storage failure.
   */
  save(policy: ProjectAgentPolicy): Promise<void>;
}
