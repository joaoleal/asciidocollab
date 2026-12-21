import type { PendingAction, ReviewComment, UserId } from '../../../src';
import type {
  AgentWaitingItem,
  AgentWaitingItemsRepository,
  AgentWaitingItemVersion,
  AgentWaitingScope,
  DeclinedAgentItems,
} from '../../../src/ports/review/agent-waiting-items.repository';
import type { InMemoryPendingActionRepository } from '../agent/in-memory-pending-action.repository';
import type { InMemoryReviewCommentRepository } from './in-memory-review-comment.repository';

/** Names an item in one version. */
function keyOf({ kind, id, updatedAt }: AgentWaitingItemVersion): string {
  return `${kind}:${id}:${updatedAt.getTime()}`;
}

/**
 * In-memory `AgentWaitingItemsRepository` over the fakes of its two kinds. Reading, comparing and
 * changing happen without an `await` in between, so on one event loop they are atomic, as the port
 * requires. An undecided action never changes, so its version is when it was made.
 */
export class InMemoryAgentWaitingItemsRepository implements AgentWaitingItemsRepository {
  constructor(
    private readonly reviews: InMemoryReviewCommentRepository,
    private readonly pendingActions: InMemoryPendingActionRepository,
  ) {}

  async list(scope: AgentWaitingScope): Promise<AgentWaitingItem[]> {
    return this.waiting(scope).items;
  }

  async declineListed(scope: AgentWaitingScope, listed: readonly AgentWaitingItemVersion[], by: UserId): Promise<DeclinedAgentItems | null> {
    const { suggestions, actions, items } = this.waiting(scope);
    const seen = new Set(listed.map((item) => keyOf(item)));
    if (listed.length !== items.length || !items.every((item) => seen.has(keyOf(item)))) return null;
    this.reviews.discard(suggestions);
    return { suggestions, actions: this.pendingActions.rejectAll(actions, by, scope.at) };
  }

  private waiting({ grantId, projectIds, at }: AgentWaitingScope): { suggestions: ReviewComment[]; actions: PendingAction[]; items: AgentWaitingItem[] } {
    const projects = new Set(projectIds.map(({ value }) => value));
    const suggestions = this.reviews.undecidedOf(grantId).filter(({ projectId }) => projects.has(projectId.value));
    const actions = this.pendingActions.waitingOf(grantId, at).filter(({ projectId }) => projects.has(projectId.value));
    return {
      suggestions,
      actions,
      items: [
        ...suggestions.map(({ id, projectId, updatedAt }) => ({ kind: 'suggestion' as const, id: id.value, projectId, updatedAt })),
        ...actions.map(({ id, projectId, createdAt }) => ({ kind: 'pending-action' as const, id: id.value, projectId, updatedAt: createdAt })),
      ],
    };
  }
}
