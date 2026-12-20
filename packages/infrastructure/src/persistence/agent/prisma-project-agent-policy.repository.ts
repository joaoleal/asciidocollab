import { Prisma, PrismaClient } from '@prisma/client';
import type { ProjectAgentPolicy as ProjectAgentPolicyRow } from '@prisma/client';
import { AgentClientId, ProjectAgentPolicy, ProjectId, UserId } from '@asciidocollab/domain';
import type { ProjectAgentPolicyRepository } from '@asciidocollab/domain';

/**
 * Reads the stored client list: null for "every approved client", otherwise an array of ids.
 *
 * @param value - The `allowedClientIds` column.
 * @returns The ids, or null.
 * @throws {Error} When the column holds anything but null or an array of strings.
 */
function toClientIds(value: Prisma.JsonValue | null): AgentClientId[] | null {
  if (value === null) return null;
  if (!Array.isArray(value)) throw new Error('allowedClientIds must be an array or null');
  return value.map((entry) => {
    if (typeof entry !== 'string') throw new Error('allowedClientIds must hold client ids');
    return AgentClientId.create(entry);
  });
}

/**
 * Rebuilds a policy from its row, through the entity's own validation.
 *
 * @param row - The stored row.
 * @returns The policy.
 */
function toDomain(row: ProjectAgentPolicyRow): ProjectAgentPolicy {
  return ProjectAgentPolicy.create({
    projectId: ProjectId.create(row.projectId),
    mode: row.mode,
    allowDirectEdits: row.allowDirectEdits,
    allowNewFiles: row.allowNewFiles,
    allowGitCommits: row.allowGitCommits,
    allowPushRequests: row.allowPushRequests,
    deleteMove: row.deleteMove,
    deletionThresholdPercent: row.deletionThresholdPercent,
    deletionThresholdChars: row.deletionThresholdChars,
    allowedClientIds: toClientIds(row.allowedClientIds),
    updatedById: row.updatedById === null ? null : UserId.create(row.updatedById),
    updatedAt: row.updatedAt,
  });
}

/** Stores project agent policies in the `project_agent_policies` table, one row per project. */
export class PrismaProjectAgentPolicyRepository implements ProjectAgentPolicyRepository {
  /** Wraps the shared Prisma client. */
  constructor(
    /** Client for the instance database. */
    private readonly prisma: PrismaClient,
  ) {}

  /**
   * @param projectId - The project whose stored policy is wanted.
   * @returns The stored policy, or null when the project has the default.
   * @throws {Error} Only on a storage failure.
   */
  async findByProject(projectId: ProjectId): Promise<ProjectAgentPolicy | null> {
    const row = await this.prisma.projectAgentPolicy.findUnique({ where: { projectId: projectId.value } });
    return row === null ? null : toDomain(row);
  }

  /**
   * @param policy - The policy as it should now be stored.
   * @returns Resolves once stored.
   * @throws {Error} Only on a storage failure.
   */
  async save(policy: ProjectAgentPolicy): Promise<void> {
    const clients = policy.allowedClientIds;
    const data = {
      mode: policy.mode,
      allowDirectEdits: policy.allowDirectEdits,
      allowNewFiles: policy.allowNewFiles,
      allowGitCommits: policy.allowGitCommits,
      allowPushRequests: policy.allowPushRequests,
      deleteMove: policy.deleteMove,
      deletionThresholdPercent: policy.deletionThresholdPercent,
      deletionThresholdChars: policy.deletionThresholdChars,
      allowedClientIds: clients === null ? Prisma.DbNull : clients.map((id) => id.value),
      updatedById: policy.updatedById?.value ?? null,
    };
    await this.prisma.projectAgentPolicy.upsert({
      where: { projectId: policy.projectId.value },
      create: { projectId: policy.projectId.value, ...data },
      update: data,
    });
  }
}
