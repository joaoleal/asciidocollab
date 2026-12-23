import * as domain from '../../../src';
import { InMemoryProposalRepository } from './in-memory-proposal.repository';
import { InMemoryReviewCommentRepository } from './in-memory-review-comment.repository';
import { describeSuggestionRepositoriesContract } from './suggestion-repositories.contract';
import { suggestionDriver } from './suggestion-driver';

const uuid = (n: number): string => `550e8400-e29b-41d4-a716-4466554400${String(n).padStart(2, '0')}`;

describeSuggestionRepositoriesContract(async () => {
  const reviews = new InMemoryReviewCommentRepository();
  return suggestionDriver(domain, reviews, new InMemoryProposalRepository(reviews), {
    projects: { first: uuid(1), second: uuid(2) },
    documents: { first: uuid(3), second: uuid(4) },
    grants: { agent: uuid(5), 'other-agent': uuid(6) },
    userId: uuid(7),
    deleteDocument: async (id) => reviews.loseDocument(domain.DocumentId.create(id)),
    async duringReplace(between, replace) {
      const count = reviews.countOpenSuggestions.bind(reviews);
      const pause = jest.spyOn(reviews, 'countOpenSuggestions').mockImplementationOnce(async (...arguments_) => {
        const open = await count(...arguments_);
        await between();
        return open;
      });
      try {
        return await replace();
      } finally {
        pause.mockRestore();
      }
    },
  });
});
