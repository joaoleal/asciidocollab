import { PrismaClient } from '@prisma/client';
import type { AgentEditSession as AgentEditSessionRow, Prisma } from '@prisma/client';
import {
  AGENT_EDIT_SESSION_LIFETIME_MS,
  AgentEditSession,
  AgentEditSessionId,
  AgentGrantId,
  FileNodeId,
  ProjectId,
} from '@asciidocollab/domain';
import type { AgentEditSessionRepository, AgentWorkSelector } from '@asciidocollab/domain';
import type { AgentActivity } from '@asciidocollab/primitives';
import { underRowLock } from '../row-locked-transaction';
import { fromJsonObjectColumn } from './json-column';

/**
 * Rebuilds a session from its row, through the entity's own validation.
 *
 * @param row - The stored row.
 * @returns The session it holds.
 */
function toDomain(row: AgentEditSessionRow): AgentEditSession {
  const lastSeen = new Map<string, number>();
  for (const [file, version] of Object.entries(fromJsonObjectColumn(row.lastSeen, 'Last seen versions'))) {
    if (typeof version !== 'number') throw new Error('A last seen version must be a number');
    lastSeen.set(file, version);
  }
  return AgentEditSession.create({
    id: AgentEditSessionId.create(row.id),
    grantId: AgentGrantId.create(row.grantId),
    projectId: ProjectId.create(row.projectId),
    fileNodeIds: row.fileNodeIds.map((id) => FileNodeId.create(id)),
    lastSeen,
    activity: row.activity,
    expiresAt: row.expiresAt,
    closedAt: row.closedAt,
    createdAt: row.createdAt,
  });
}

/** Narrows a query to the sessions that are open. */
function openAt(now: Date): Prisma.AgentEditSessionWhereInput {
  return { closedAt: null, expiresAt: { gt: now } };
}

/** Narrows a query to the sessions a selector names. */
function selected(selector: AgentWorkSelector): Prisma.AgentEditSessionWhereInput {
  switch (selector.kind) {
    case 'grant': {
      return { grantId: selector.grantId.value };
    }
    case 'user': {
      return { grant: { userId: selector.userId.value } };
    }
    case 'project': {
      return { projectId: selector.projectId.value };
    }
    case 'member': {
      return { projectId: selector.projectId.value, grant: { userId: selector.userId.value } };
    }
    case 'grantInProject': {
      return { grantId: selector.grantId.value, projectId: selector.projectId.value };
    }
    case 'client': {
      return { grant: { agentClientId: selector.agentClientId.value } };
    }
    case 'all': {
      return {};
    }
  }
}

/** Stores the files agents work on in `agent_edit_sessions`; every change is one conditional statement on its own column. */
export class PrismaAgentEditSessionRepository implements AgentEditSessionRepository {
  /** Wraps the shared Prisma client. */
  constructor(
    /** Client for the instance database. */
    private readonly prisma: PrismaClient,
  ) {}

  /**
   * The count and the insert run under the grant's row lock, so sessions opened at once take turns and
   * cannot pass the limit together.
   *
   * @param session - A new session.
   * @param openLimit - How many open sessions its grant may have.
   * @returns Whether it was stored.
   * @throws {DatabaseContentionError} When the creation could not get its turn in time.
   * @throws {Error} On another storage failure.
   */
  async create(session: AgentEditSession, openLimit: number): Promise<boolean> {
    return underRowLock(this.prisma, { kind: 'grant', id: session.grantId.value }, async (transaction) => {
      const open = await transaction.agentEditSession.count({ where: { grantId: session.grantId.value, ...openAt(session.createdAt) } });
      if (open >= openLimit) return false;
      await transaction.agentEditSession.create({
        data: {
          id: session.id.value,
          grantId: session.grantId.value,
          projectId: session.projectId.value,
          fileNodeIds: session.fileNodeIds.map(({ value }) => value),
          lastSeen: Object.fromEntries(session.lastSeen),
          activity: session.activity,
          expiresAt: session.expiresAt,
          createdAt: session.createdAt,
        },
      });
      return true;
    });
  }

  /**
   * @param grantId - The grant asking.
   * @param id - The session it names.
   * @param now - The current time.
   * @returns The session, or null when the grant has no such open one.
   * @throws {Error} Only on a storage failure.
   */
  async findOpen(grantId: AgentGrantId, id: AgentEditSessionId, now: Date): Promise<AgentEditSession | null> {
    const row = await this.prisma.agentEditSession.findFirst({ where: { id: id.value, grantId: grantId.value, ...openAt(now) } });
    return row === null ? null : toDomain(row);
  }

  /**
   * @param grantId - The grant that made a request.
   * @param now - When it did.
   * @returns Its open sessions, the oldest first.
   * @throws {Error} Only on a storage failure.
   */
  async renewOpen(grantId: AgentGrantId, now: Date): Promise<AgentEditSession[]> {
    const due = new Date(now.getTime() + AGENT_EDIT_SESSION_LIFETIME_MS);
    await this.prisma.agentEditSession.updateMany({
      where: { grantId: grantId.value, closedAt: null, expiresAt: { gt: now, lt: due } },
      data: { expiresAt: due },
    });
    const rows = await this.prisma.agentEditSession.findMany({
      where: { grantId: grantId.value, ...openAt(now) },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => toDomain(row));
  }

  /**
   * @param projectId - Where the agents work.
   * @param now - The current time.
   * @returns The open sessions of every grant there, the newest first.
   * @throws {Error} Only on a storage failure.
   */
  async listOpen(projectId: ProjectId, now: Date): Promise<AgentEditSession[]> {
    const rows = await this.prisma.agentEditSession.findMany({
      where: { projectId: projectId.value, ...openAt(now) },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    });
    return rows.map((row) => toDomain(row));
  }

  /**
   * @param grantId - The grant asking.
   * @param id - The session it names.
   * @param activity - What the agent does from now on.
   * @param now - The current time.
   * @returns The session as it is then, or null when the grant has no such open one.
   * @throws {Error} Only on a storage failure.
   */
  async changeActivity(grantId: AgentGrantId, id: AgentEditSessionId, activity: AgentActivity, now: Date): Promise<AgentEditSession | null> {
    const rows = await this.prisma.agentEditSession.updateManyAndReturn({
      where: { id: id.value, grantId: grantId.value, ...openAt(now) },
      data: { activity },
    });
    return rows.length === 0 ? null : toDomain(rows[0]);
  }

  /**
   * Sets one key of the stored versions inside the database, so that versions of other files noted at the
   * same time stay. Which sessions are open is asked first: an ended one that is still written to is gone.
   *
   * @param grantId - The grant that read.
   * @param fileNodeId - What it read.
   * @param version - The version the agent now has.
   * @param now - The current time.
   * @returns Once noted.
   * @throws {Error} Only on a storage failure.
   */
  async markSeen(grantId: AgentGrantId, fileNodeId: FileNodeId, version: number, now: Date): Promise<void> {
    const file = fileNodeId.value;
    const open = await this.prisma.agentEditSession.findMany({
      where: { grantId: grantId.value, fileNodeIds: { has: file }, ...openAt(now) },
      select: { id: true },
    });
    for (const { id } of open) {
      await this.prisma.$executeRaw`
        UPDATE "agent_edit_sessions"
        SET "lastSeen" = jsonb_set("lastSeen", ARRAY[${file}::text], to_jsonb(${version}::bigint))
        WHERE "id" = ${id}::uuid AND COALESCE(("lastSeen" ->> ${file}::text)::bigint, -1) < ${version}::bigint
      `;
    }
  }

  /**
   * @param grantId - The grant asking.
   * @param id - The session it names.
   * @param now - The current time.
   * @returns The session this call closed, or null when the grant has no such open one.
   * @throws {Error} Only on a storage failure.
   */
  async close(grantId: AgentGrantId, id: AgentEditSessionId, now: Date): Promise<AgentEditSession | null> {
    const [closed] = await this.closeWhere({ id: id.value, grantId: grantId.value }, now);
    return closed ?? null;
  }

  /**
   * @param selector - Whose sessions, and where.
   * @param now - The current time.
   * @returns The sessions this call closed.
   * @throws {Error} Only on a storage failure.
   */
  async closeAll(selector: AgentWorkSelector, now: Date): Promise<AgentEditSession[]> {
    return this.closeWhere(selected(selector), now);
  }

  /**
   * @param now - The current time.
   * @returns How many closed or expired sessions went.
   * @throws {Error} Only on a storage failure.
   */
  async deleteEnded(now: Date): Promise<number> {
    const { count } = await this.prisma.agentEditSession.deleteMany({ where: { OR: [{ closedAt: { not: null } }, { expiresAt: { lte: now } }] } });
    return count;
  }

  /** Closes the open sessions a condition names. */
  private async closeWhere(where: Prisma.AgentEditSessionWhereInput, now: Date): Promise<AgentEditSession[]> {
    const rows = await this.prisma.agentEditSession.updateManyAndReturn({ where: { ...where, ...openAt(now) }, data: { closedAt: now } });
    return rows.map((row) => toDomain(row));
  }
}
