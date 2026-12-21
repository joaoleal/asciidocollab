import { Prisma } from '@prisma/client';
import type { PrismaClient, Proposal as ProposalRow } from '@prisma/client';
import { AgentGrantId, ProjectId, Proposal, ProposalId, ReviewCommentId, UserId } from '@asciidocollab/domain';
import type { ProposalRepository, ProposalWrite, ReviewComment, SuggestionReplacement } from '@asciidocollab/domain';
import { countOpenSuggestions, toDomainReviewComment, toPersistenceReviewComment } from './prisma-review-comment.repository';

/** How often a transaction that lost against a concurrent one is tried again before it is an error. */
const MAX_ATTEMPTS = 10;

/**
 * Tells whether the database refused a transaction because of a concurrent one. Prisma reports it with
 * its own code during a query, and as the driver's bare error when the refusal comes at the commit.
 *
 * @param error - What the transaction failed with.
 * @returns True when running it again can succeed.
 */
function lostToAnother(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) return error.code === 'P2034';
  if (!(error instanceof Error) || typeof error.cause !== 'object' || error.cause === null) return false;
  return 'kind' in error.cause && error.cause.kind === 'TransactionWriteConflict';
}

/**
 * Rebuilds a proposal from its row, through the entity's own validation.
 *
 * @param row - The stored row.
 * @returns The proposal.
 */
function toDomain(row: ProposalRow): Proposal {
  return Proposal.create({
    id: ProposalId.create(row.id),
    projectId: ProjectId.create(row.projectId),
    grantId: row.grantId === null ? null : AgentGrantId.create(row.grantId),
    authorUserId: row.authorUserId === null ? null : UserId.create(row.authorUserId),
    title: row.title,
    rationale: row.rationale,
    answersThreadId: row.answersThreadId === null ? null : ReviewCommentId.create(row.answersThreadId),
    requestedById: row.requestedById === null ? null : UserId.create(row.requestedById),
    createdAt: row.createdAt,
  });
}

/**
 * Stores proposals in `proposals` and their suggestions in `review_comments`. The count and the insert
 * run in one serializable transaction: of two that would pass the limit together the database refuses
 * one, which then runs again and sees the other's rows.
 */
export class PrismaProposalRepository implements ProposalRepository {
  /** Wraps the shared Prisma client. */
  constructor(
    /** Client for the instance database. */
    private readonly prisma: PrismaClient,
  ) {}

  /**
   * @param proposal - What the agent sent, as a whole.
   * @param suggestions - The single changes it consists of.
   * @param openLimit - How many open suggestions its grant may have in the project.
   * @returns Whether it was stored, or that the limit stands in the way.
   * @throws {Error} Only on a storage failure.
   */
  async create(proposal: Proposal, suggestions: readonly ReviewComment[], openLimit: number): Promise<ProposalWrite> {
    return this.serializable(async (transaction) => {
      const open = await countOpenSuggestions(transaction, proposal.projectId, proposal.grantId);
      if (open + suggestions.length > openLimit) return { kind: 'limit', open };
      await transaction.proposal.create({
        data: {
          id: proposal.id.value,
          projectId: proposal.projectId.value,
          grantId: proposal.grantId?.value ?? null,
          authorUserId: proposal.authorUserId?.value ?? null,
          title: proposal.title,
          rationale: proposal.rationale,
          answersThreadId: proposal.answersThreadId?.value ?? null,
          requestedById: proposal.requestedById?.value ?? null,
          createdAt: proposal.createdAt,
        },
      });
      await transaction.reviewComment.createMany({ data: suggestions.map((item) => toPersistenceReviewComment(item)) });
      return { kind: 'stored' };
    });
  }

  /**
   * @param replacement - What to replace with what.
   * @returns Whether it was done, or what stands in the way.
   * @throws {Error} Only on a storage failure.
   */
  async replaceSuggestion({ projectId, grantId, outdated, suggestions, openLimit }: SuggestionReplacement): Promise<ProposalWrite> {
    return this.serializable(async (transaction) => {
      const row = await transaction.reviewComment.findFirst({
        where: {
          id: outdated.id.value,
          projectId: projectId.value,
          grantId: grantId.value,
          kind: 'SUGGESTION',
          updatedAt: outdated.updatedAt,
        },
      });
      if (row === null || toDomainReviewComment(row).outcome !== 'OUTDATED') return { kind: 'gone' };
      const open = await countOpenSuggestions(transaction, projectId, grantId);
      if (open + suggestions.length > openLimit) return { kind: 'limit', open };
      await transaction.reviewComment.delete({ where: { id: row.id } });
      await transaction.reviewComment.createMany({ data: suggestions.map((item) => toPersistenceReviewComment(item)) });
      return { kind: 'stored' };
    });
  }

  /**
   * @param projectId - The tenant scope.
   * @param ids - The proposals to load.
   * @returns Those found.
   * @throws {Error} Only on a storage failure.
   */
  async findByIds(projectId: ProjectId, ids: readonly ProposalId[]): Promise<Proposal[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.proposal.findMany({
      where: { id: { in: ids.map((id) => id.value) }, projectId: projectId.value },
    });
    return rows.map((row) => toDomain(row));
  }

  /** Runs work as if no other transaction ran at the same time, again when the database found one that did. */
  private async serializable<T>(work: (transaction: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.prisma.$transaction(work, { isolationLevel: 'Serializable' });
      } catch (error) {
        if (!lostToAnother(error) || attempt === MAX_ATTEMPTS) throw error;
      }
    }
  }
}
