import { PrismaClient } from '@prisma/client';
import type { Prisma } from '@prisma/client';
import { AgentClientId, AgentGrant, AgentGrantId, ProjectId, Timestamps, UserId } from '@asciidocollab/domain';
import type { AgentGrantQuotas, AgentGrantRepository } from '@asciidocollab/domain';
import type { AgentGrantProjectRemovedReason, AgentGrantRevokedReason } from '@asciidocollab/primitives';
import { underRowLock } from '../row-locked-transaction';
import { serializable } from '../serializable-transaction';
import { fromScopeColumn, toScopeColumn } from './agent-scope-column';

/** A grant row with its project rows in grant order. */
const WITH_PROJECTS = { projects: { orderBy: [{ createdAt: 'asc' }, { projectId: 'asc' }] } } satisfies Prisma.AgentGrantInclude;

type GrantRow = Prisma.AgentGrantGetPayload<{ include: typeof WITH_PROJECTS }>;

/**
 * Reads one quota out of the stored JSON object.
 *
 * @param value - The `quotas` column, already known to be an object.
 * @param key - The quota to read.
 * @returns The number stored under `key`.
 * @throws {Error} When it is missing or not a number.
 */
function quota(value: Prisma.JsonObject, key: keyof AgentGrantQuotas): number {
  const entry = value[key];
  if (typeof entry !== 'number') throw new Error(`Agent grant quota ${key} is not a number`);
  return entry;
}

/**
 * Reads the stored quotas.
 *
 * @param value - The `quotas` column.
 * @returns The three limits, each checked to be a number.
 * @throws {Error} When the column is not an object of numbers.
 */
function toQuotas(value: Prisma.JsonValue): AgentGrantQuotas {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Agent grant quotas must be an object');
  }
  return {
    editsPerDay: quota(value, 'editsPerDay'),
    openSuggestionsPerProject: quota(value, 'openSuggestionsPerProject'),
    suggestionsPerProposal: quota(value, 'suggestionsPerProposal'),
  };
}

/** A grant that is not revoked and still covers a project. */
const LIVE = { state: { not: 'REVOKED' }, projects: { some: { removedAt: null } } } satisfies Prisma.AgentGrantWhereInput;

/**
 * Rebuilds a grant from its rows, through the entity's own validation. Deleting a project deletes its
 * grant rows with it, so a grant can be left without one although nobody revoked it (a consent given
 * while its project was being deleted); it lost its access all the same, and reads as revoked.
 *
 * @param row - The grant row with its project rows.
 * @returns The grant.
 */
function toDomain(row: GrantRow): AgentGrant {
  const orphaned = row.state !== 'REVOKED' && !row.projects.some((project) => project.removedAt === null);
  return AgentGrant.create(
    {
      id: AgentGrantId.create(row.id),
      userId: UserId.create(row.userId),
      agentClientId: AgentClientId.create(row.agentClientId),
      scopes: row.scopes.map((scope) => fromScopeColumn(scope)),
      pathPatterns: row.pathPatterns,
      allowRequestsFromEditors: row.allowRequestsFromEditors,
      expiresAt: row.expiresAt,
      lastUsedAt: row.lastUsedAt,
      state: orphaned ? 'REVOKED' : row.state,
      pauseReason: orphaned ? null : row.pauseReason,
      pausedAt: pausedAtOf(row, orphaned),
      revokedReason: orphaned ? 'NO_PROJECTS' : row.revokedReason,
      quotas: toQuotas(row.quotas),
      projects: row.projects.map((project) => ({
        projectId: ProjectId.create(project.projectId),
        removedAt: project.removedAt,
        removedReason: project.removedReason,
      })),
    },
    new Timestamps(row.createdAt, row.updatedAt),
  );
}

/**
 * Reads when a grant was paused. A row paused before the pause time had its own column (a database whose
 * schema was pushed over it) holds none; its last change is the best record of the pause there is.
 *
 * @param row - The grant row.
 * @param orphaned - Whether the row reads as revoked because it lost every project.
 * @returns The pause time of a paused grant, null for any other.
 */
function pausedAtOf(row: GrantRow, orphaned: boolean): Date | null {
  if (orphaned || row.state !== 'PAUSED') return null;
  return row.pausedAt ?? row.updatedAt;
}

/** Rolls back a listed revocation whose list is no longer the truth; never leaves the adapter. */
class ListedGrantsChanged extends Error {}

/**
 * Stores grants in `agent_grants` and their project rows in `agent_grant_projects`. The bulk changes
 * are conditional updates (`state <> REVOKED`, `removedAt IS NULL`), so a grant two processes race to
 * revoke is reported by exactly one of them.
 */
export class PrismaAgentGrantRepository implements AgentGrantRepository {
  /** Wraps the shared Prisma client. */
  constructor(
    /** Client for the instance database. */
    private readonly prisma: PrismaClient,
  ) {}

  /**
   * @param grant - The grant as it should now be stored, with every project row it ever had.
   * @returns Resolves once the grant and its rows are stored together.
   * @throws {Error} Only on a storage failure.
   */
  async save(grant: AgentGrant): Promise<void> {
    await this.prisma.$transaction((transaction) => this.store(transaction, grant, { lastUsedAt: grant.lastUsedAt }));
  }

  /**
   * Reads, changes and stores the grant in one serializable transaction. Every other writer updates the
   * grant's own row too, so the database refuses this transaction when one got there first, and it runs
   * again on what that writer stored.
   *
   * @param id - The grant to change.
   * @param apply - Computes the changed grant from the stored one.
   * @returns The grant as now stored, or null.
   * @throws {DatabaseContentionError} When it keeps losing against concurrent writers.
   * @throws {Error} What `apply` throws, or on another storage failure.
   */
  async change(id: AgentGrantId, apply: (stored: AgentGrant) => AgentGrant): Promise<AgentGrant | null> {
    return serializable(this.prisma, async (transaction) => {
      const row = await transaction.agentGrant.findUnique({ where: { id: id.value }, include: WITH_PROJECTS });
      if (row === null) return null;
      const stored = toDomain(row);
      const changed = apply(stored);
      if (changed === stored) return changed;
      // Only here is a project that left known to be given back, and not just missing its removal in an old copy.
      const restored = stored.projects.filter((row) => row.removedAt !== null && changed.coversProject(row.projectId));
      if (restored.length > 0) {
        await transaction.agentGrantProject.updateMany({
          where: { grantId: id.value, projectId: { in: restored.map((row) => row.projectId.value) } },
          data: { removedAt: null, removedReason: null },
        });
      }
      await this.store(transaction, changed, {});
      return changed;
    });
  }

  /**
   * @param id - The grant a token or a page names.
   * @returns The grant with its project rows, or null.
   * @throws {Error} Only on a storage failure.
   */
  async findById(id: AgentGrantId): Promise<AgentGrant | null> {
    const row = await this.prisma.agentGrant.findUnique({ where: { id: id.value }, include: WITH_PROJECTS });
    return row === null ? null : toDomain(row);
  }

  /**
   * @param userId - The user who delegated.
   * @returns The user's grants, newest first.
   * @throws {Error} Only on a storage failure.
   */
  async listForUser(userId: UserId): Promise<AgentGrant[]> {
    const rows = await this.prisma.agentGrant.findMany({
      where: { userId: userId.value },
      include: WITH_PROJECTS,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    });
    return rows.map((row) => toDomain(row));
  }

  /**
   * @param agentClientId - The client whose grants are listed.
   * @returns Its active and paused grants.
   * @throws {Error} Only on a storage failure.
   */
  async listForClient(agentClientId: AgentClientId): Promise<AgentGrant[]> {
    const rows = await this.prisma.agentGrant.findMany({
      where: { ...LIVE, agentClientId: agentClientId.value },
      include: WITH_PROJECTS,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    });
    return rows.map((row) => toDomain(row));
  }

  /**
   * @param before - The start of the current UTC day.
   * @param at - When the sweep runs.
   * @returns The grants resumed, read back after the conditional update.
   * @throws {Error} Only on a storage failure.
   */
  async resumeQuotaPausedBefore(before: Date, at: Date): Promise<AgentGrant[]> {
    const resumed = await this.prisma.agentGrant.updateManyAndReturn({
      where: {
        state: 'PAUSED',
        pauseReason: 'QUOTA',
        // A row paused before the pause time had its own column counts as paused at its last change.
        OR: [{ pausedAt: { lt: before } }, { pausedAt: null, updatedAt: { lt: before } }],
      },
      data: { state: 'ACTIVE', pauseReason: null, pausedAt: null, updatedAt: at },
      select: { id: true },
    });
    if (resumed.length === 0) return [];
    const rows = await this.prisma.agentGrant.findMany({
      where: { id: { in: resumed.map((row) => row.id) } },
      include: WITH_PROJECTS,
      orderBy: { id: 'asc' },
    });
    return rows.map((row) => toDomain(row));
  }

  /**
   * Written by hand because Prisma would stamp `updatedAt` too, and a use is no change of the grant: a
   * person who revokes the list they were shown must not be refused because an agent went on working.
   *
   * @param id - The grant the agent used.
   * @param at - When the agent used it.
   * @returns Resolves once recorded; a revoked grant or an earlier time changes nothing.
   * @throws {Error} Only on a storage failure.
   */
  async recordUse(id: AgentGrantId, at: Date): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE "agent_grants" SET "lastUsedAt" = ${at}
      WHERE "id" = ${id.value}::uuid AND "state" <> 'REVOKED' AND "lastUsedAt" < ${at}`;
  }

  /**
   * @param projectId - The project whose agents are wanted.
   * @returns The active grants with a live row for it.
   * @throws {Error} Only on a storage failure.
   */
  async findActiveForProject(projectId: ProjectId): Promise<AgentGrant[]> {
    const rows = await this.prisma.agentGrant.findMany({
      where: { state: 'ACTIVE', projects: { some: { projectId: projectId.value, removedAt: null } } },
      include: WITH_PROJECTS,
      orderBy: { id: 'asc' },
    });
    return rows.map((row) => toDomain(row));
  }

  /**
   * @param projectId - The project whose agents are listed.
   * @returns The active and paused grants with a live row for it, newest first.
   * @throws {Error} Only on a storage failure.
   */
  async listLiveForProject(projectId: ProjectId): Promise<AgentGrant[]> {
    const rows = await this.prisma.agentGrant.findMany({
      where: { state: { not: 'REVOKED' }, projects: { some: { projectId: projectId.value, removedAt: null } } },
      include: WITH_PROJECTS,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    });
    return rows.map((row) => toDomain(row));
  }

  /**
   * @param userId - The user whose agents all lose access.
   * @param reason - Why.
   * @param at - When.
   * @returns The grants this call revoked.
   * @throws {Error} Only on a storage failure.
   */
  async revokeAllForUser(userId: UserId, reason: AgentGrantRevokedReason, at: Date): Promise<AgentGrant[]> {
    return this.revokeWhere({ userId: userId.value }, reason, at);
  }

  /**
   * Revokes the listed grants in one transaction, each with an update conditional on its user, its
   * state and the `updatedAt` shown, in id order so two of these never deadlock; then counts the
   * user's grants still live. A missed condition or a grant left over rolls everything back. Under
   * read committed a row changed by a transaction that committed first fails its condition, and a
   * change waiting on a row lock re-reads the row and finds it revoked.
   *
   * @param userId - The user whose grants were listed.
   * @param listed - Every grant as shown.
   * @param reason - Why.
   * @param at - When.
   * @returns The grants revoked, or null when the list was not the current one.
   * @throws {Error} Only on a storage failure.
   */
  async revokeListedForUser(
    userId: UserId,
    listed: ReadonlyArray<{ readonly id: AgentGrantId; readonly updatedAt: Date }>,
    reason: AgentGrantRevokedReason,
    at: Date,
  ): Promise<AgentGrant[] | null> {
    const ordered = listed.toSorted((a, b) => a.id.value.localeCompare(b.id.value));
    if (new Set(ordered.map((item) => item.id.value)).size !== ordered.length) return null;
    const revoked = await this.prisma.$transaction(async (tx) => {
      for (const item of ordered) {
        const result = await tx.agentGrant.updateMany({
          where: { id: item.id.value, userId: userId.value, state: { not: 'REVOKED' }, updatedAt: item.updatedAt },
          data: { state: 'REVOKED', pauseReason: null, pausedAt: null, revokedReason: reason, updatedAt: at },
        });
        if (result.count !== 1) throw new ListedGrantsChanged();
      }
      const remaining = await tx.agentGrant.count({ where: { ...LIVE, userId: userId.value } });
      if (remaining !== 0) throw new ListedGrantsChanged();
      return ordered.map((item) => item.id.value);
    }).catch((error: unknown) => {
      if (error instanceof ListedGrantsChanged) return null;
      throw error;
    });
    return revoked === null ? null : this.loadAll(revoked);
  }

  /**
   * @param userId - The user whose grants lose the project, or null for every user's.
   * @param projectId - The project the grants lose.
   * @param reason - Why.
   * @param at - When.
   * @returns The grants this call changed.
   * @throws {Error} Only on a storage failure.
   */
  async markProjectRemoved(
    userId: UserId | null,
    projectId: ProjectId,
    reason: AgentGrantProjectRemovedReason,
    at: Date,
  ): Promise<AgentGrant[]> {
    const candidates = await this.prisma.agentGrant.findMany({
      where: {
        ...(userId === null ? {} : { userId: userId.value }),
        state: { not: 'REVOKED' },
        projects: { some: { projectId: projectId.value, removedAt: null } },
      },
      select: { id: true },
    });
    const changed: string[] = [];
    for (const { id } of candidates) {
      // The grant's row first, as every other change of a grant takes it: the other way round two of them
      // would wait for each other, and two last projects removed at once would each see the other one left.
      const won = await underRowLock(this.prisma, { kind: 'grant', id }, async (tx) => {
        const removed = await tx.agentGrantProject.updateMany({
          where: { grantId: id, projectId: projectId.value, removedAt: null },
          data: { removedAt: at, removedReason: reason },
        });
        if (removed.count === 0) return false;
        const live = await tx.agentGrantProject.count({ where: { grantId: id, removedAt: null } });
        await tx.agentGrant.updateMany({
          where: { id, state: { not: 'REVOKED' } },
          data:
            live === 0
              ? { state: 'REVOKED', pauseReason: null, pausedAt: null, revokedReason: 'NO_PROJECTS', updatedAt: at }
              : { updatedAt: at },
        });
        return true;
      });
      if (won) changed.push(id);
    }
    return this.loadAll(changed);
  }

  /**
   * @param at - The sweep's current time.
   * @returns The grants this call revoked with `EXPIRED`.
   * @throws {Error} Only on a storage failure.
   */
  async expireBefore(at: Date): Promise<AgentGrant[]> {
    return this.revokeWhere({ expiresAt: { lte: at } }, 'EXPIRED', at);
  }

  /**
   * @param before - Grants last used strictly before this are idle.
   * @param at - The sweep's current time.
   * @returns The grants this call revoked with `IDLE`.
   * @throws {Error} Only on a storage failure.
   */
  async idleBefore(before: Date, at: Date): Promise<AgentGrant[]> {
    return this.revokeWhere({ lastUsedAt: { lt: before } }, 'IDLE', at);
  }

  /**
   * Revokes each unrevoked grant matching a filter with its own conditional update, so a grant another
   * process revoked first, or one that no longer matches because its agent just used it, is left out.
   *
   * @param where - Which grants.
   * @param reason - Why.
   * @param at - When.
   * @returns The grants this call revoked.
   */
  private async revokeWhere(
    where: Prisma.AgentGrantWhereInput,
    reason: AgentGrantRevokedReason,
    at: Date,
  ): Promise<AgentGrant[]> {
    const candidates = await this.prisma.agentGrant.findMany({
      where: { ...where, state: { not: 'REVOKED' } },
      select: { id: true },
    });
    const revoked: string[] = [];
    for (const { id } of candidates) {
      const result = await this.prisma.agentGrant.updateMany({
        where: { ...where, id, state: { not: 'REVOKED' } },
        data: { state: 'REVOKED', pauseReason: null, pausedAt: null, revokedReason: reason, updatedAt: at },
      });
      if (result.count === 1) revoked.push(id);
    }
    return this.loadAll(revoked);
  }

  private async loadAll(ids: readonly string[]): Promise<AgentGrant[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.agentGrant.findMany({
      where: { id: { in: [...ids] } },
      include: WITH_PROJECTS,
      orderBy: { id: 'asc' },
    });
    return rows.map((row) => toDomain(row));
  }

  /** Writes a grant with its project rows; the last use is written only when given. */
  private async store(transaction: Prisma.TransactionClient, grant: AgentGrant, use: { readonly lastUsedAt?: Date }): Promise<void> {
    const data = {
      userId: grant.userId.value,
      agentClientId: grant.agentClientId.value,
      scopes: grant.scopes.map((scope) => toScopeColumn(scope)),
      pathPatterns: grant.pathPatterns.map((pattern) => pattern.value),
      allowRequestsFromEditors: grant.allowRequestsFromEditors,
      expiresAt: grant.expiresAt,
      state: grant.state,
      pauseReason: grant.pauseReason,
      pausedAt: grant.pausedAt,
      revokedReason: grant.revokedReason,
      quotas: { ...grant.quotas },
      updatedAt: grant.updatedAt,
    };
    const createdAt = grant.createdAt;
    // Revocation is final: nothing overwrites a revoked row, so a stale copy cannot revive it and
    // a second revocation cannot replace the first reason.
    const updated = await transaction.agentGrant.updateMany({
      where: { id: grant.id.value, state: { not: 'REVOKED' } },
      data: { ...data, ...use },
    });
    if (updated.count === 0) {
      const exists = await transaction.agentGrant.findUnique({ where: { id: grant.id.value }, select: { id: true } });
      if (exists !== null) return;
      await transaction.agentGrant.create({ data: { id: grant.id.value, createdAt, ...data, lastUsedAt: grant.lastUsedAt } });
    }
    for (const [index, row] of grant.projects.entries()) {
      const rowData = { removedAt: row.removedAt, removedReason: row.removedReason };
      // A copy loaded before a removal was stored must not clear it; `change` clears one that is given back.
      if (row.removedAt === null) {
        await transaction.agentGrantProject.createMany({
          data: [{ grantId: grant.id.value, projectId: row.projectId.value, createdAt: new Date(createdAt.getTime() + index) }],
          skipDuplicates: true,
        });
        continue;
      }
      await transaction.agentGrantProject.upsert({
        where: { grantId_projectId: { grantId: grant.id.value, projectId: row.projectId.value } },
        // Rows keep the grant's order through their creation time: one millisecond apart.
        create: {
          grantId: grant.id.value,
          projectId: row.projectId.value,
          createdAt: new Date(createdAt.getTime() + index),
          ...rowData,
        },
        update: rowData,
      });
    }
  }
}
