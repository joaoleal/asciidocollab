import { Prisma, PrismaClient } from '@prisma/client';
import type { ProjectAgentPolicy as ProjectAgentPolicyRow } from '@prisma/client';
import { AgentClientId, ProjectAgentPolicy, ProjectId, UserId } from '@asciidocollab/domain';
import type { ProjectAgentPolicyRepository } from '@asciidocollab/domain';
import { serializable } from '../serializable-transaction';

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
    await this.store(this.prisma, policy);
  }

  /**
   * Reads, changes and stores the policy in one serializable transaction, which runs again on what another
   * writer stored when one got there first.
   *
   * @param projectId - Whose policy is changed.
   * @param apply - Computes the changed policy from the stored one, or from null.
   * @returns The policy before and after.
   * @throws {DatabaseContentionError} When it keeps losing against concurrent writers.
   * @throws {Error} What `apply` throws, or on another storage failure.
   */
  async change<T extends ProjectAgentPolicy | null>(
    projectId: ProjectId,
    apply: (stored: ProjectAgentPolicy | null) => T,
  ): Promise<{ before: ProjectAgentPolicy | null; after: T }> {
    return serializable(this.prisma, async (transaction) => {
      const row = await transaction.projectAgentPolicy.findUnique({ where: { projectId: projectId.value } });
      const before = row === null ? null : toDomain(row);
      const after = apply(before);
      if (after !== null && after !== before) await this.store(transaction, after);
      return { before, after };
    });
  }

  /** Inserts or replaces the row of a policy. */
  private async store(client: Pick<PrismaClient, 'projectAgentPolicy'>, policy: ProjectAgentPolicy): Promise<void> {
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
    await client.projectAgentPolicy.upsert({
      where: { projectId: policy.projectId.value },
      create: { projectId: policy.projectId.value, ...data },
      update: data,
    });
  }
}
