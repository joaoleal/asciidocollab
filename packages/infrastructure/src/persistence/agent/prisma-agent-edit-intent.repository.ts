import { PrismaClient } from '@prisma/client';
import type { AgentEditIntentRepository, AuditLog, AuditLogId } from '@asciidocollab/domain';
import { deepCloneAsJsonValue, toPersistenceAuditLog } from '../admin/prisma-audit-log.repository';

/** Stores the direct edits being made in `agent_edit_intents`, in the shape of the audit rows they may become. */
export class PrismaAgentEditIntentRepository implements AgentEditIntentRepository {
  /** Wraps the shared Prisma client. */
  constructor(
    /** Client for the instance database. */
    private readonly prisma: PrismaClient,
  ) {}

  /**
   * @param record - What to record when nobody settles the edit.
   * @returns Resolves once stored.
   * @throws {Error} Only on a storage failure.
   */
  async begin(record: AuditLog): Promise<void> {
    await this.prisma.agentEditIntent.create({
      data: {
        id: record.id.value,
        projectId: record.projectId?.value ?? null,
        userId: record.userId?.value ?? null,
        action: record.action,
        resourceType: record.resourceType,
        resourceId: record.resourceId,
        startedAt: record.timestamp,
        metadata: deepCloneAsJsonValue(record.metadata),
      },
    });
  }

  /**
   * @param id - Names the edit.
   * @param record - What to record instead, or null for nothing.
   * @returns Resolves once both are done.
   * @throws {Error} Only on a storage failure; neither is done then.
   */
  async settle(id: AuditLogId, record: AuditLog | null): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.agentEditIntent.deleteMany({ where: { id: id.value } }),
      ...(record === null ? [] : [this.prisma.auditLog.create({ data: toPersistenceAuditLog(record) })]),
    ]);
  }

  /**
   * Moves the rows in one statement, so of two sweeps each row is taken by one and none is lost between.
   *
   * @param startedBefore - The latest start of an edit that is given up on.
   * @returns How many were moved.
   * @throws {Error} Only on a storage failure.
   */
  async recordAbandoned(startedBefore: Date): Promise<number> {
    return this.prisma.$executeRaw`
      WITH abandoned AS (DELETE FROM "agent_edit_intents" WHERE "startedAt" <= ${startedBefore} RETURNING *)
      INSERT INTO "AuditLog" ("id", "userId", "projectId", "action", "resourceType", "resourceId", "timestamp", "metadata")
      SELECT "id", "userId", "projectId", "action", "resourceType", "resourceId", "startedAt", "metadata" FROM abandoned`;
  }
}
