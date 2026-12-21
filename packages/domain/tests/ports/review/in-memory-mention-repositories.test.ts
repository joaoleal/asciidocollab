import * as domain from '../../../src';
import { InMemoryAgentRequestRepository } from '../agent/in-memory-agent-request.repository';
import { InMemoryReviewCommentRepository } from './in-memory-review-comment.repository';
import { InMemoryReviewMentionRepository } from './in-memory-review-mention.repository';
import { mentionDriver } from './mention-driver';
import { describeMentionRepositoriesContract } from './mention-repositories.contract';

const uuid = (n: number): string => `550e8400-e29b-41d4-a716-4466554400${String(n).padStart(2, '0')}`;

describeMentionRepositoriesContract(async () => {
  const reviews = new InMemoryReviewCommentRepository();
  return mentionDriver(
    domain,
    { reviews, mentions: new InMemoryReviewMentionRepository(reviews), requests: new InMemoryAgentRequestRepository(reviews) },
    { project: uuid(1), document: uuid(2), grants: { agent: uuid(5), 'other-agent': uuid(6) }, userId: uuid(7), otherUserId: uuid(8) },
  );
});
