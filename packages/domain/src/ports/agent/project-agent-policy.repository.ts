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

  /**
   * Changes a project's policy as one atomic step: the change is computed from the policy as it is stored
   * now, so none of two changes made at once undoes the other.
   *
   * @param projectId - Whose policy is changed.
   * @param apply - Computes the changed policy from the stored one, or from null when none is stored; it may
   *   run more than once, and what it throws reaches the caller with nothing stored. Returning the stored
   *   instance, or null, stores nothing.
   * @returns The policy before, null when none was stored, and what `apply` returned.
   * @throws {Error} What `apply` throws, or on a storage failure.
   */
  change<T extends ProjectAgentPolicy | null>(
    projectId: ProjectId,
    apply: (stored: ProjectAgentPolicy | null) => T,
  ): Promise<{ before: ProjectAgentPolicy | null; after: T }>;
}
