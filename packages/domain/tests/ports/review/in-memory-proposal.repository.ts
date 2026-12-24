import type { Proposal } from '../../../src/entities/proposal';
import type { ReviewComment } from '../../../src/entities/review-comment';
import type { ProposalRepository, ProposalWrite, SuggestionReplacement } from '../../../src/ports/review/proposal.repository';
import type { ReviewCommentRepository } from '../../../src/ports/review/review-comment.repository';
import type { ProjectId } from '../../../src/value-objects/ids/project-id';
import type { ProposalId } from '../../../src/value-objects/ids/proposal-id';

/**
 * In-memory `ProposalRepository` over the review items of a test. One write runs at a time, so the count
 * and the insert are one step, as the port requires.
 */
export class InMemoryProposalRepository implements ProposalRepository {
  private readonly storage = new Map<string, Proposal>();
  private last: Promise<unknown> = Promise.resolve();

  constructor(private readonly items: ReviewCommentRepository) {}

  async create(proposal: Proposal, suggestions: readonly ReviewComment[], openLimit: number): Promise<ProposalWrite> {
    return this.oneAtATime(async () => {
      const open = await this.items.countOpenSuggestions(proposal.projectId, proposal.grantId);
      if (open + suggestions.length > openLimit) return { kind: 'limit', open };
      this.storage.set(proposal.id.value, proposal);
      for (const suggestion of suggestions) await this.items.create(suggestion);
      return { kind: 'stored' };
    });
  }

  async replaceSuggestion({ projectId, grantId, outdated, suggestions, openLimit }: SuggestionReplacement): Promise<ProposalWrite> {
    return this.oneAtATime(async () => {
      const [stored] = await this.items.findSuggestions(projectId, [outdated.id]);
      if (stored?.outcome !== 'OUTDATED' || stored.updatedAt.getTime() !== outdated.updatedAt.getTime()) return { kind: 'gone' };
      const open = await this.items.countOpenSuggestions(projectId, grantId);
      if (open + suggestions.length > openLimit) return { kind: 'limit', open };
      const closed = await this.items.closeSuggestions(projectId, [outdated], grantId);
      if (closed.length === 0) return { kind: 'gone' };
      for (const suggestion of suggestions) await this.items.create(suggestion);
      return { kind: 'stored' };
    });
  }

  async findByIds(projectId: ProjectId, ids: readonly ProposalId[]): Promise<Proposal[]> {
    return ids.flatMap((id) => {
      const proposal = this.storage.get(id.value);
      return proposal?.projectId.equals(projectId) === true ? [proposal] : [];
    });
  }

  private async oneAtATime<T>(work: () => Promise<T>): Promise<T> {
    const result = this.last.then(work);
    this.last = result.catch(() => undefined);
    return result;
  }
}
