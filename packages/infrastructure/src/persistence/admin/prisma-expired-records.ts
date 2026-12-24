import type { Prisma, PrismaClient } from '@prisma/client';
import { GIT_OPERATIONS_KEPT_PER_KIND, ROUTINE_AGENT_ACTIONS } from '@asciidocollab/domain';
import type { ExpiredRecordKind, ExpiredRecords } from '@asciidocollab/domain';

/** The query of one kind: takes the cutoff and the batch size, gives how many rows it removed. */
type DeleteBatch = (before: Date, limit: number) => Promise<number>;

/**
 * Finds a batch of rows, then deletes them.
 *
 * @param rows - A running query for the ids of at most one batch.
 * @param remove - Deletes rows by id, checking again that they still qualify.
 * @returns How many were deleted.
 */
async function deleteFound(rows: Promise<{ id: string }[]>, remove: (id: { in: string[] }) => Promise<{ count: number }>): Promise<number> {
  const found = await rows;
  if (found.length === 0) return 0;
  const { count } = await remove({ in: found.map(({ id }) => id) });
  return count;
}

/** PostgreSQL adapter of {@link ExpiredRecords}. */
export class PrismaExpiredRecords implements ExpiredRecords {
  private readonly batches: Readonly<Record<ExpiredRecordKind, DeleteBatch>> = {
    sessions: (before, take) => {
      const where = { expiresAt: { lte: before } };
      const { session } = this.prisma;
      return deleteFound(session.findMany({ where, take, select: { id: true } }), (id) => session.deleteMany({ where: { ...where, id } }));
    },
    accountTokens: (before, take) => this.deleteAccountTokens(before, take),
    invitations: (before, take) => {
      const where = { expiresAt: { lte: before } };
      const { userInvitation } = this.prisma;
      return deleteFound(userInvitation.findMany({ where, take, select: { id: true } }), (id) => userInvitation.deleteMany({ where: { ...where, id } }));
    },
    routineAgentActivity: (before, take) => this.deleteRoutineActivity(before, take),
    readNotifications: (before, take) => this.deleteNotifications({ readAt: { lte: before } }, take),
    notifications: (before, take) => this.deleteNotifications({ createdAt: { lte: before } }, take),
    decidedActions: (before, take) => {
      const where: Prisma.PendingActionWhereInput = { updatedAt: { lte: before }, state: { notIn: ['PENDING', 'APPROVED'] } };
      const { pendingAction } = this.prisma;
      return deleteFound(pendingAction.findMany({ where, take, select: { id: true } }), (id) => pendingAction.deleteMany({ where: { ...where, id } }));
    },
    emptyProposals: (before, take) => {
      const where: Prisma.ProposalWhereInput = { createdAt: { lte: before }, suggestions: { none: {} } };
      const { proposal } = this.prisma;
      return deleteFound(proposal.findMany({ where, take, select: { id: true } }), (id) => proposal.deleteMany({ where: { ...where, id } }));
    },
    agentUsage: async (before, take) => {
      const { agentUsageDay } = this.prisma;
      const days = await agentUsageDay.findMany({ where: { day: { lte: before } }, take, select: { grantId: true, day: true } });
      if (days.length === 0) return 0;
      const { count } = await agentUsageDay.deleteMany({ where: { OR: days } });
      return count;
    },
    unapprovedAgentClients: (before, take) => {
      const where: Prisma.AgentClientWhereInput = {
        updatedAt: { lte: before },
        state: 'PENDING',
        // An approved or suspended program waits again when a review finds its ID page changed.
        reviewedAt: null,
        createdVia: { in: ['DYNAMIC_REGISTRATION', 'METADATA_DOCUMENT'] },
        grants: { none: {} },
      };
      const { agentClient } = this.prisma;
      return deleteFound(agentClient.findMany({ where, take, select: { id: true } }), (id) => agentClient.deleteMany({ where: { ...where, id } }));
    },
    // Whether enough newer ones exist is looked up per operation in the index, never by ranking the whole table.
    gitOperations: (before, limit) => this.prisma.$executeRaw`
      DELETE FROM "GitOperation" WHERE "id" IN (
        SELECT old."id" FROM "GitOperation" AS old
        WHERE old."createdAt" <= ${before} AND (old."finishedAt" IS NULL OR old."finishedAt" <= ${before})
          AND old."state" IN ('SUCCEEDED', 'FAILED', 'ABORTED')
          AND EXISTS (
            SELECT 1 FROM "GitOperation" AS newer
            WHERE newer."projectId" = old."projectId" AND newer."kind" = old."kind"
              AND (newer."createdAt", newer."id") > (old."createdAt", old."id")
            ORDER BY newer."createdAt" OFFSET ${GIT_OPERATIONS_KEPT_PER_KIND - 1} LIMIT 1
          )
        ORDER BY old."createdAt"
        LIMIT ${limit}
      )`,
  };

  /**
   * @param prisma - The Prisma client used for database operations.
   */
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * Deletes a batch of one kind; {@link ExpiredRecords.deleteBatch} says what qualifies.
   *
   * @param kind - Which records.
   * @param before - The latest moment at which a deleted record ended.
   * @param limit - Most records of each table to delete now.
   * @returns How many were deleted.
   * @throws {Error} Only on a storage failure.
   */
  deleteBatch(kind: ExpiredRecordKind, before: Date, limit: number): Promise<number> {
    return this.batches[kind](before, limit);
  }

  /**
   * Audit entries of the routine actions, one action at a time and oldest first. That follows the index by
   * action and time; asked for all actions at once, the database reads the whole log, most of which stays.
   */
  private async deleteRoutineActivity(before: Date, limit: number): Promise<number> {
    const { auditLog } = this.prisma;
    let deleted = 0;
    for (const action of ROUTINE_AGENT_ACTIONS) {
      if (deleted >= limit) break;
      const where = { action, timestamp: { lte: before } };
      const oldest = auditLog.findMany({ where, orderBy: { timestamp: 'asc' }, take: limit - deleted, select: { id: true } });
      deleted += await deleteFound(oldest, (id) => auditLog.deleteMany({ where: { ...where, id } }));
    }
    return deleted;
  }

  /** The links of password resets, email changes and email verifications, each in its own table. */
  private async deleteAccountTokens(before: Date, take: number): Promise<number> {
    const where = { expiresAt: { lte: before } };
    const query = { where, take, select: { id: true } };
    const { passwordResetToken, emailChangeToken, emailVerificationToken } = this.prisma;
    const counts = [
      await deleteFound(passwordResetToken.findMany(query), (id) => passwordResetToken.deleteMany({ where: { ...where, id } })),
      await deleteFound(emailChangeToken.findMany(query), (id) => emailChangeToken.deleteMany({ where: { ...where, id } })),
      await deleteFound(emailVerificationToken.findMany(query), (id) => emailVerificationToken.deleteMany({ where: { ...where, id } })),
    ];
    return counts.reduce((sum, count) => sum + count, 0);
  }

  /** Notifications that match, read or not. */
  private deleteNotifications(where: Prisma.NotificationWhereInput, take: number): Promise<number> {
    const { notification } = this.prisma;
    return deleteFound(notification.findMany({ where, take, select: { id: true } }), (id) => notification.deleteMany({ where: { ...where, id } }));
  }
}
