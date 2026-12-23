import type { Prisma, PrismaClient } from '@prisma/client';
import { ProjectId } from '@asciidocollab/domain';
import type {
  AgentWaitingItem,
  AgentWaitingItemsRepository,
  AgentWaitingItemVersion,
  AgentWaitingScope,
  DeclinedAgentItems,
  UserId,
} from '@asciidocollab/domain';
import { toDomainPendingAction } from '../agent/prisma-pending-action.repository';
import { serializable } from '../serializable-transaction';
import { toDomainReviewComment } from './prisma-review-comment.repository';

/** The suggestions that wait: open and outdated ones, not one being accepted right now. */
function suggestionsWhere({ grantId, projectIds }: AgentWaitingScope): Prisma.ReviewCommentWhereInput {
  return {
    kind: 'SUGGESTION',
    grantId: grantId.value,
    projectId: { in: projectIds.map(({ value }) => value) },
    outcome: { in: ['OPEN', 'OUTDATED'] },
  };
}

/** The actions that wait: undecided and not expired. */
function actionsWhere({ grantId, projectIds, at }: AgentWaitingScope): Prisma.PendingActionWhereInput {
  return {
    grantId: grantId.value,
    projectId: { in: projectIds.map(({ value }) => value) },
    state: 'PENDING',
    expiresAt: { gt: at },
  };
}

/** Names an item in one version. */
function keyOf({ kind, id, updatedAt }: AgentWaitingItemVersion): string {
  return `${kind}:${id}:${updatedAt.getTime()}`;
}

/**
 * Reads what waits in `review_comments` and `pending_actions`. Declining compares and changes both in one
 * serializable transaction: when anything the comparison read changes meanwhile, the database refuses the
 * transaction, which then runs again and sees the difference.
 */
export class PrismaAgentWaitingItemsRepository implements AgentWaitingItemsRepository {
  /** Wraps the shared Prisma client. */
  constructor(
    /** Client for the instance database. */
    private readonly prisma: PrismaClient,
  ) {}

  /**
   * @param scope - Whose items, and where.
   * @returns All that wait, each with its version.
   * @throws {Error} Only on a storage failure.
   */
  async list(scope: AgentWaitingScope): Promise<AgentWaitingItem[]> {
    return this.waiting(this.prisma, scope);
  }

  /**
   * @param scope - Whose items, and where.
   * @param listed - Every item as the person saw it.
   * @param by - Who declines.
   * @returns What was declined, or null when the list was not the current one.
   * @throws {DatabaseContentionError} When it keeps losing against concurrent writers.
   * @throws {Error} On another storage failure.
   */
  async declineListed(scope: AgentWaitingScope, listed: readonly AgentWaitingItemVersion[], by: UserId): Promise<DeclinedAgentItems | null> {
    const seen = new Set(listed.map((item) => keyOf(item)));
    return serializable(this.prisma, async (transaction) => {
      const current = await this.waiting(transaction, scope);
      if (listed.length !== current.length || !current.every((item) => seen.has(keyOf(item)))) return null;
      const suggestions = await transaction.reviewComment.findMany({ where: suggestionsWhere(scope) });
      await transaction.reviewComment.deleteMany({ where: suggestionsWhere(scope) });
      const actions = await transaction.pendingAction.updateManyAndReturn({
        where: actionsWhere(scope),
        data: { state: 'REJECTED', decidedById: by.value, decidedAt: scope.at },
      });
      return {
        suggestions: suggestions.map((row) => toDomainReviewComment(row)),
        actions: actions.map((row) => toDomainPendingAction(row)),
      };
    });
  }

  private async waiting(client: Prisma.TransactionClient, scope: AgentWaitingScope): Promise<AgentWaitingItem[]> {
    const select = { id: true, projectId: true, updatedAt: true } as const;
    const suggestions = await client.reviewComment.findMany({ where: suggestionsWhere(scope), select });
    const actions = await client.pendingAction.findMany({ where: actionsWhere(scope), select });
    return [
      ...suggestions.map((row) => ({ ...row, kind: 'suggestion' as const, projectId: ProjectId.create(row.projectId) })),
      ...actions.map((row) => ({ ...row, kind: 'pending-action' as const, projectId: ProjectId.create(row.projectId) })),
    ];
  }
}
