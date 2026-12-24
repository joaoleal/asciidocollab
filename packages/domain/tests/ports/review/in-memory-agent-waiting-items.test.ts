import * as domain from '../../../src';
import { InMemoryPendingActionRepository } from '../agent/in-memory-pending-action.repository';
import { describeAgentWaitingItemsContract } from './agent-waiting-items.contract';
import { InMemoryAgentWaitingItemsRepository } from './in-memory-agent-waiting-items.repository';
import { InMemoryReviewCommentRepository } from './in-memory-review-comment.repository';
import { waitingItemsDriver } from './waiting-items-driver';

const uuid = (n: number): string => `550e8400-e29b-41d4-a716-4466554400${String(n).padStart(2, '0')}`;

describeAgentWaitingItemsContract(async () => {
  const reviews = new InMemoryReviewCommentRepository();
  const pendingActions = new InMemoryPendingActionRepository();
  return waitingItemsDriver(
    domain,
    { waiting: new InMemoryAgentWaitingItemsRepository(reviews, pendingActions), reviews, pendingActions },
    {
      projects: { first: uuid(1), second: uuid(2) },
      documents: { first: uuid(3), second: uuid(4) },
      grants: { agent: uuid(5), 'other-agent': uuid(6) },
      userId: uuid(7),
    },
  );
});
