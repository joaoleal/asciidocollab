import type { PrismaClient, Proposal as ProposalRow } from '@prisma/client';
import { AgentGrantId, ProjectId, Proposal, ProposalId, ReviewCommentId, UserId } from '@asciidocollab/domain';
import type { ProposalRepository, ProposalWrite, ReviewComment, SuggestionReplacement } from '@asciidocollab/domain';
import { underRowLock } from '../row-locked-transaction';
import { countOpenSuggestions, toDomainReviewComment, toPersistenceReviewComment } from './prisma-review-comment.repository';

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
 * run under the project's row lock, which every write against the limit takes first: they take turns,
 * and each counts all the rows the ones before it stored.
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
   * @throws {DatabaseContentionError} When the write could not get its turn in time.
   * @throws {Error} On another storage failure.
   */
  async create(proposal: Proposal, suggestions: readonly ReviewComment[], openLimit: number): Promise<ProposalWrite> {
    return underRowLock(this.prisma, { kind: 'project', id: proposal.projectId.value }, async (transaction) => {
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
   * @throws {DatabaseContentionError} When the write could not get its turn in time.
   * @throws {Error} On another storage failure.
   */
  async replaceSuggestion({ projectId, grantId, outdated, suggestions, openLimit }: SuggestionReplacement): Promise<ProposalWrite> {
    return underRowLock(this.prisma, { kind: 'project', id: projectId.value }, async (transaction) => {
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
      // Conditional on the version read, so a change that committed since, without the lock, leaves it alone.
      const deleted = await transaction.reviewComment.deleteMany({ where: { id: row.id, updatedAt: row.updatedAt } });
      if (deleted.count === 0) return { kind: 'gone' };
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
}
