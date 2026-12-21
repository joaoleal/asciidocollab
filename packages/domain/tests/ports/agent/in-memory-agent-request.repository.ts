import type { AgentGrantId, AgentRequest, AgentRequestRepository, ReviewCommentId, UserId } from '../../../src';
import type { InMemoryReviewCommentRepository } from '../review/in-memory-review-comment.repository';

/** In-memory `AgentRequestRepository` over the comments the requests were made in, with which they go. */
export class InMemoryAgentRequestRepository implements AgentRequestRepository {
  private readonly storage = new Map<string, AgentRequest>();

  constructor(private readonly comments: InMemoryReviewCommentRepository) {}

  async save(request: AgentRequest, askedText: string): Promise<AgentRequest> {
    const changed = request.delivered && this.comments.bodyOf(request.commentId) !== askedText;
    const stored = changed ? request.afterTextChanged() : request;
    this.storage.set(stored.id.value, stored);
    return stored;
  }

  async listForComments(commentIds: readonly ReviewCommentId[]): Promise<AgentRequest[]> {
    const wanted = new Set(commentIds.map((id) => id.value));
    return this.present().filter(({ commentId }) => wanted.has(commentId.value));
  }

  async findLastDelivered(threadId: ReviewCommentId, grantId: AgentGrantId): Promise<AgentRequest | null> {
    const inThread = this.present().filter(
      (request) => request.delivered && request.grantId.value === grantId.value && this.comments.threadOf(request.commentId)?.value === threadId.value,
    );
    return inThread.at(-1) ?? null;
  }

  async withdrawAskedByOthers(commentId: ReviewCommentId, editorId: UserId): Promise<void> {
    for (const request of this.present()) {
      const byOther = request.delivered && request.commentId.equals(commentId) && !request.requestedById.equals(editorId);
      if (byOther) this.storage.set(request.id.value, request.afterTextChanged());
    }
  }

  private present(): AgentRequest[] {
    return [...this.storage.values()]
      .filter(({ commentId }) => this.comments.threadOf(commentId) !== null)
      .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }
}
