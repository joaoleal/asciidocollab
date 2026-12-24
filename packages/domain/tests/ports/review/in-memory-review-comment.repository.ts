import { ReviewComment } from '../../../src/entities/review-comment';
import { ReviewCommentId } from '../../../src/value-objects/ids/review-comment-id';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { DocumentId } from '../../../src/value-objects/ids/document-id';
import { AgentGrantId } from '../../../src/value-objects/ids/agent-grant-id';
import { Timestamps } from '../../../src/value-objects/common/timestamps';
import {
  ReviewCommentRepository,
  ListByDocumentOptions,
  ListByProjectFilters,
  SuggestionExpiry,
  SuggestionFilters,
  SuggestionKey,
  SuggestionVersion,
} from '../../../src/ports/review/review-comment.repository';

/** Copies an item as the store would load it, so that a caller changing its copy changes nothing stored. */
function copyOf(item: ReviewComment, documentId: DocumentId | null = item.documentId): ReviewComment {
  // A test's own kind of item keeps the behaviour it was given.
  if (item.constructor !== ReviewComment) return item;
  return new ReviewComment(
    item.id,
    item.projectId,
    documentId,
    item.parentId,
    item.kind,
    item.body,
    item.authorId,
    item.status,
    item.assigneeId,
    item.dueDate,
    item.resolvedAt,
    item.resolvedById,
    item.anchor,
    new Timestamps(item.createdAt, item.updatedAt),
    item.suggestion,
    item.assigneeGrantId,
    item.authorGrantId,
  );
}

/**
 * In-memory ReviewCommentRepository for use-case tests. Cascades thread deletes; tenant-filtered. Every
 * compare-and-set runs without an `await` between its read and its write, so on one event loop it is
 * atomic, as the port requires.
 */
export class InMemoryReviewCommentRepository implements ReviewCommentRepository {
  private readonly storage = new Map<string, ReviewComment>();
  private withoutDocument = 0;

  async create(comment: ReviewComment): Promise<void> {
    this.storage.set(comment.id.value, copyOf(comment));
  }

  async update(comment: ReviewComment): Promise<boolean> {
    const stored = this.storage.get(comment.id.value);
    const { updatedAt, lineHint } = comment.loaded;
    if (stored?.projectId.value !== comment.projectId.value) return false;
    if (stored.updatedAt.getTime() !== updatedAt.getTime() || (stored.anchor?.lineHint ?? null) !== lineHint) return false;
    this.storage.set(comment.id.value, copyOf(comment));
    return true;
  }

  async findById(projectId: ProjectId, id: ReviewCommentId): Promise<ReviewComment | null> {
    const found = this.storage.get(id.value);
    return found && found.projectId.value === projectId.value ? copyOf(found) : null;
  }

  async listByDocument(
    projectId: ProjectId,
    documentId: DocumentId,
    options: ListByDocumentOptions,
  ): Promise<ReviewComment[]> {
    return this.all(projectId)
      .filter((c) => c.documentId?.value === documentId.value)
      .filter((c) => options.includeResolved || c.isReply() || !c.isResolved())
      .map((c) => copyOf(c));
  }

  async listByProject(projectId: ProjectId, filters: ListByProjectFilters): Promise<ReviewComment[]> {
    return this.discussion(projectId)
      .filter((c) => {
        if (filters.documentId && c.documentId?.value !== filters.documentId.value) return false;
        if (filters.assigneeId && c.assigneeId?.value !== filters.assigneeId.value) return false;
        if (filters.status && c.status !== filters.status) return false;
        return true;
      })
      .map((c) => copyOf(c));
  }

  async delete(projectId: ProjectId, id: ReviewCommentId): Promise<void> {
    if (this.storage.get(id.value)?.projectId.value === projectId.value) this.remove(id.value);
  }

  async deleteByDocument(projectId: ProjectId, documentId: DocumentId): Promise<number> {
    return this.removeAll(this.discussion(projectId).filter((c) => c.documentId?.value === documentId.value));
  }

  async deleteByProject(projectId: ProjectId): Promise<number> {
    return this.removeAll(this.discussion(projectId));
  }

  async countByDocument(projectId: ProjectId, documentId: DocumentId): Promise<number> {
    return this.discussion(projectId).filter((c) => c.documentId?.value === documentId.value).length;
  }

  async countByProject(projectId: ProjectId): Promise<number> {
    return this.discussion(projectId).length;
  }

  async saveLineHint(comment: ReviewComment): Promise<boolean> {
    const stored = this.versioned(comment.projectId, comment);
    if (stored === undefined || stored.anchor === null || comment.anchor === null || comment.anchor.lineHint === null) return false;
    stored.refreshAnchorLineHint(comment.anchor.lineHint);
    return true;
  }

  async claimForAccept(projectId: ProjectId, versions: readonly SuggestionVersion[], now: Date): Promise<ReviewComment[]> {
    return versions.flatMap((version) => {
      const stored = this.versioned(projectId, version);
      if (stored?.outcome !== 'OPEN') return [];
      stored.startAccepting(now);
      return [copyOf(stored)];
    });
  }

  async deleteAccepted(projectId: ProjectId, ids: readonly ReviewCommentId[]): Promise<void> {
    for (const item of this.claimed(projectId, ids)) this.remove(item.id.value);
  }

  async markAcceptOutdated(projectId: ProjectId, ids: readonly ReviewCommentId[], now: Date): Promise<void> {
    for (const item of this.claimed(projectId, ids)) item.markOutdated(now);
  }

  async reopenClaimed(projectId: ProjectId, ids: readonly ReviewCommentId[], now: Date): Promise<void> {
    for (const item of this.claimed(projectId, ids)) item.stopAccepting(now);
  }

  async closeSuggestions(
    projectId: ProjectId,
    versions: readonly SuggestionVersion[],
    grantId: AgentGrantId | null,
  ): Promise<ReviewComment[]> {
    return versions.flatMap((version) => {
      const stored = this.versioned(projectId, version);
      if (stored?.suggestion === undefined || stored.suggestion === null || stored.suggestion.outcome === 'ACCEPTING') return [];
      if (grantId !== null && stored.suggestion.grantId?.value !== grantId.value) return [];
      this.remove(stored.id.value);
      return [stored];
    });
  }

  async findSuggestions(projectId: ProjectId, ids: readonly ReviewCommentId[]): Promise<ReviewComment[]> {
    return ids.flatMap((id) => {
      const stored = this.storage.get(id.value);
      return stored?.isSuggestion() === true && stored.projectId.equals(projectId) ? [copyOf(stored)] : [];
    });
  }

  async listSuggestionKeys(projectId: ProjectId, filters: SuggestionFilters): Promise<SuggestionKey[]> {
    return this.all(projectId)
      .filter((c) => c.isSuggestion() && c.outcome !== 'ACCEPTING')
      .filter((c) => filters.grantId === undefined || c.suggestion?.grantId?.value === filters.grantId.value)
      .filter((c) => filters.documentId === undefined || c.documentId?.value === filters.documentId.value)
      .filter((c) => filters.targetFileNodeId === undefined || c.suggestion?.targetFileNodeId?.value === filters.targetFileNodeId.value)
      .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id.value < b.id.value ? -1 : 1))
      .map((c) => ({ id: c.id, createdAt: c.createdAt, open: c.outcome === 'OPEN' }));
  }

  async countOpenSuggestions(projectId: ProjectId, grantId: AgentGrantId | null): Promise<number> {
    const keys = await this.listSuggestionKeys(projectId, grantId === null ? {} : { grantId });
    return keys.filter((key) => key.open).length;
  }

  async listReplies(projectId: ProjectId, rootIds: readonly ReviewCommentId[]): Promise<ReviewComment[]> {
    const roots = new Set(rootIds.map((id) => id.value));
    return this.all(projectId)
      .filter((c) => c.parentId !== null && roots.has(c.parentId.value))
      .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map((c) => copyOf(c));
  }

  async countOpenAnswers(projectId: ProjectId, threadId: ReviewCommentId): Promise<number> {
    return this.all(projectId).filter(
      (c) => c.suggestion?.answersThreadId?.value === threadId.value && c.suggestion.outcome !== 'OUTDATED',
    ).length;
  }

  async expireBefore({ acceptingSince, untouchedSince, now }: SuggestionExpiry): Promise<ReviewComment[]> {
    const limits = { ACCEPTING: acceptingSince, OPEN: untouchedSince };
    return [...this.storage.values()].flatMap((item) => {
      const outcome = item.suggestion?.outcome;
      if (outcome === undefined || outcome === 'OUTDATED' || item.updatedAt.getTime() > limits[outcome].getTime()) return [];
      item.markOutdated(now);
      return [copyOf(item)];
    });
  }

  async deleteWithoutDocument(): Promise<number> {
    const removed = this.withoutDocument;
    this.withoutDocument = 0;
    return removed;
  }

  /**
   * Finds the thread an item is in, whichever project that is.
   *
   * @param id - The first item of a thread, or a reply.
   * @returns The id of the thread's first item, or null when the item is gone.
   */
  threadOf(id: ReviewCommentId): ReviewCommentId | null {
    const item = this.storage.get(id.value);
    return item === undefined ? null : (item.parentId ?? item.id);
  }

  /**
   * Reads the text of an item now, without an `await`, for stores that compare with it.
   *
   * @param id - The comment, task or reply.
   * @returns Its body, or null when the item is gone.
   */
  bodyOf(id: ReviewCommentId): string | null {
    return this.storage.get(id.value)?.body ?? null;
  }

  /**
   * Does to the items of a document what deleting its file does to them.
   *
   * @param documentId - The deleted document.
   */
  loseDocument(documentId: DocumentId): void {
    for (const [key, item] of this.storage) {
      if (item.documentId?.value !== documentId.value) continue;
      const root = item.parentId === null ? item : this.storage.get(item.parentId.value);
      if (root?.isSuggestion() === true) {
        this.storage.set(key, copyOf(item, null));
      } else {
        if (item.isRoot()) this.withoutDocument += 1;
        this.storage.delete(key);
      }
    }
  }

  /**
   * Reads, in one step, the suggestions of an agent that wait for a decision.
   *
   * @param grantId - The agent's grant.
   * @returns Open and outdated ones, in every project.
   */
  undecidedOf(grantId: AgentGrantId): ReviewComment[] {
    return [...this.storage.values()]
      .filter(({ suggestion }) => suggestion?.grantId?.value === grantId.value && suggestion.outcome !== 'ACCEPTING')
      .map((item) => copyOf(item));
  }

  /**
   * Deletes, in one step, suggestions with their threads.
   *
   * @param items - The suggestions.
   */
  discard(items: readonly ReviewComment[]): void {
    for (const { id } of items) this.remove(id.value);
  }

  /** The stored item itself, not a copy, when it is still in the version somebody saw. */
  private versioned(projectId: ProjectId, version: { id: ReviewCommentId; updatedAt: Date }): ReviewComment | undefined {
    const stored = this.storage.get(version.id.value);
    if (stored?.projectId.value !== projectId.value) return undefined;
    return stored.updatedAt.getTime() === version.updatedAt.getTime() ? stored : undefined;
  }

  private claimed(projectId: ProjectId, ids: readonly ReviewCommentId[]): ReviewComment[] {
    const wanted = new Set(ids.map((id) => id.value));
    return this.all(projectId).filter((c) => wanted.has(c.id.value) && c.suggestion?.outcome === 'ACCEPTING');
  }

  private all(projectId: ProjectId): ReviewComment[] {
    return [...this.storage.values()].filter((c) => c.projectId.value === projectId.value);
  }

  /** Comments and tasks with their replies: everything but suggestions and what was said about them. */
  private discussion(projectId: ProjectId): ReviewComment[] {
    return this.all(projectId).filter((c) => {
      const root = c.parentId === null ? c : this.storage.get(c.parentId.value);
      return root?.isSuggestion() !== true;
    });
  }

  private remove(id: string): void {
    this.storage.delete(id);
    // Cascade the thread: remove replies whose parent is this root.
    for (const [key, item] of this.storage) {
      if (item.parentId?.value === id) this.storage.delete(key);
    }
  }

  private removeAll(items: readonly ReviewComment[]): number {
    for (const item of items) this.storage.delete(item.id.value);
    return items.length;
  }
}
