import type { SuggestionOperation, SuggestionOutcome } from '@asciidocollab/primitives';
import { ReviewCommentId } from '../value-objects/ids/review-comment-id';
import { ProjectId } from '../value-objects/ids/project-id';
import { DocumentId } from '../value-objects/ids/document-id';
import { UserId } from '../value-objects/ids/user-id';
import type { AgentGrantId } from '../value-objects/ids/agent-grant-id';
import { Timestamps } from '../value-objects/common/timestamps';
import { ReviewAnchor } from '../value-objects/review/review-anchor';
import { REJECT_REASON_MAX_LENGTH, SUGGESTION_TEXT_MAX_BYTES, type SuggestionDetails } from '../value-objects/review/suggestion-details';
import { ReviewItemKind, ReviewItemStatus, isResolvedStatus } from '../constants/review';
import { ReviewOperationInvalidError } from '../errors/review/review-operation-invalid';

/** Operations that change text at an anchor in a document. */
const TEXT_OPERATIONS: ReadonlySet<SuggestionOperation> = new Set<SuggestionOperation>(['REPLACE', 'INSERT', 'DELETE']);

/** Operations that put a staged binary file into the project. */
const BINARY_OPERATIONS: ReadonlySet<SuggestionOperation> = new Set<SuggestionOperation>(['ADD_BINARY', 'REPLACE_BINARY']);

/** Checks a text change: a place in the text, and new text unless it only deletes. */
function checkTextSuggestion(details: SuggestionDetails, anchor: ReviewAnchor | null): void {
  const exact = anchor?.quote?.exact;
  if (exact === undefined) throw new Error('a text suggestion needs an anchor');
  if (details.operation === 'INSERT' && exact !== '') throw new Error('an insertion is anchored between two characters');
  if (details.operation !== 'INSERT' && exact === '') throw new Error('a replacement or deletion is anchored to the text it removes');
  if (details.operation === 'DELETE' && details.text !== null) throw new Error('a deletion carries no text');
  if (details.operation !== 'DELETE' && details.text === null) throw new Error('a replacement or insertion carries its text');
}

/** Checks a change of a whole file: no document and no anchor, and what each operation needs instead. */
function checkFileSuggestion(details: SuggestionDetails, anchor: ReviewAnchor | null, documentId: DocumentId | null): void {
  if (anchor !== null) throw new Error('a file suggestion carries no anchor');
  if (documentId !== null) throw new Error('a file suggestion belongs to no document');
  if (details.operation === 'REPLACE_BINARY') {
    if (details.targetPath !== null) throw new Error('a file replacement names the file, not a path');
  } else if (details.targetPath === null || details.targetPath === '') {
    throw new Error('a new file needs a target path');
  }
  if (details.operation === 'CREATE_FILE' && details.text === null) throw new Error('a new text file needs its text');
  if (details.operation !== 'CREATE_FILE' && details.text !== null) throw new Error('a binary suggestion carries no text');
}

/** Checks everything a suggestion carries beyond a comment. */
function checkSuggestion(details: SuggestionDetails | null, anchor: ReviewAnchor | null, documentId: DocumentId | null): void {
  if (details === null) throw new Error('a suggestion must carry its change');
  if (details.text !== null && Buffer.byteLength(details.text, 'utf8') > SUGGESTION_TEXT_MAX_BYTES) {
    throw new Error('a suggestion text must not exceed 256 KiB');
  }
  if (details.rejectReason !== null && details.rejectReason.length > REJECT_REASON_MAX_LENGTH) {
    throw new Error(`a reject reason must not exceed ${REJECT_REASON_MAX_LENGTH} characters`);
  }
  if (TEXT_OPERATIONS.has(details.operation)) checkTextSuggestion(details, anchor);
  else checkFileSuggestion(details, anchor, documentId);
}

/** What a stored review item looked like when it was read: a change is stored only over that. */
export interface ReviewItemVersion {
  /** Its version. */
  readonly updatedAt: Date;
  /** Its line hint, which is re-measured without a new version; null without an anchor or hint. */
  readonly lineHint: number | null;
}

/**
 * A single review item — a comment, a task or a suggested change — attached to a document passage.
 * A root item (`parentId === null`) plus its replies forms a thread.
 *
 * The aggregate owns every review invariant and state transition. Resolution has
 * exactly one internal writer ({@link ReviewComment._stampResolved} /
 * {@link ReviewComment._clearResolved}) shared by the task-status path and the
 * comment-resolve path, so the timestamps are identical regardless of entry.
 *
 * @invariant `body` is non-empty, except on a suggestion, whose proposal may explain it instead.
 * @invariant A reply carries no anchor, status, assignee, or due date and is a comment.
 * @invariant `status`/`assignee`/`dueDate` are non-null only on task-kind items.
 * @invariant A task has at most one assignee: a member or an agent.
 * @invariant Only a reply is written by an agent as `authorGrantId` says; a suggestion names its agent in its details.
 * @invariant A suggestion is a root item and is never resolved or converted: it is accepted or rejected.
 * @invariant Anchor fields exist only on root items, and only an insertion is anchored to an empty passage.
 * @invariant Comments, tasks and replies have a document. A text suggestion loses its document when the file is
 *   deleted and then counts as outdated; a suggestion about a whole file never has one. A binary suggestion
 *   whose staged file is gone counts as outdated too.
 * @invariant Only a suggestion carries `suggestion` details, and it always does.
 * @invariant A suggestion's outcome goes from open to accepting, and from either to outdated.
 */
export class ReviewComment {
  private _kind: ReviewItemKind;
  private _body: string;
  private _status: ReviewItemStatus | null;
  private _assigneeId: UserId | null;
  private _assigneeGrantId: AgentGrantId | null;
  private _dueDate: Date | null;
  private _resolvedAt: Date | null;
  private _resolvedById: UserId | null;
  private _anchor: ReviewAnchor | null;
  private _timestamps: Timestamps;
  private _suggestion: SuggestionDetails | null;
  private readonly _loaded: ReviewItemVersion;

  /**
   * @throws {Error} If any structural invariant is violated.
   */
  constructor(
    /** Unique identifier of the item. */
    public readonly id: ReviewCommentId,
    /** Owning project (tenant key). */
    public readonly projectId: ProjectId,
    /**
     * Document the item is attached to; null for a suggestion about a whole file or one whose file is gone,
     * and for a reply in such a suggestion's thread.
     */
    public readonly documentId: DocumentId | null,
    /** Root item id when this is a reply; null for roots. */
    public readonly parentId: ReviewCommentId | null,
    kind: ReviewItemKind,
    body: string,
    /** Authoring user, or null when that user was deleted. */
    public readonly authorId: UserId | null,
    status: ReviewItemStatus | null = null,
    assigneeId: UserId | null = null,
    dueDate: Date | null = null,
    resolvedAt: Date | null = null,
    resolvedById: UserId | null = null,
    anchor: ReviewAnchor | null = null,
    timestamps: Timestamps = new Timestamps(),
    suggestion: SuggestionDetails | null = null,
    assigneeGrantId: AgentGrantId | null = null,
    /** The grant of the agent that wrote this reply for its author; null for a person's own words. */
    public readonly authorGrantId: AgentGrantId | null = null,
  ) {
    if (kind === 'suggestion') {
      if (parentId === null) checkSuggestion(suggestion, anchor, documentId);
    } else {
      if (body.trim().length === 0) throw new Error('review body must be non-empty');
      // A reply's document is its thread's: one about a suggestion loses it with the suggestion's file.
      if (documentId === null && parentId === null) throw new Error('a comment or task must have a document');
      if (suggestion !== null) throw new Error('only a suggestion carries a suggested change');
      if (anchor?.quote?.exact === '') throw new Error('anchor quote.exact must be non-empty');
    }

    const isReply = parentId !== null;
    if (isReply) {
      if (kind !== 'comment') throw new Error('a reply must be a comment');
      if (anchor !== null) throw new Error('a reply must not carry an anchor');
      if (status !== null) throw new Error('a reply must not carry a status');
      if (assigneeId !== null || assigneeGrantId !== null) throw new Error('a reply must not carry an assignee');
      if (dueDate !== null) throw new Error('a reply must not carry a due date');
    } else if (kind === 'comment') {
      if (status !== null) throw new Error('a comment must not carry a status');
      if (assigneeId !== null || assigneeGrantId !== null) throw new Error('a comment must not carry an assignee');
      if (dueDate !== null) throw new Error('a comment must not carry a due date');
    } else if (kind === 'suggestion') {
      if (status !== null) throw new Error('a suggestion must not carry a status');
      if (assigneeId !== null || assigneeGrantId !== null) throw new Error('a suggestion must not carry an assignee');
      if (dueDate !== null) throw new Error('a suggestion must not carry a due date');
      if (resolvedAt !== null) throw new Error('a suggestion is never resolved');
    } else {
      // root task
      if (status === null) throw new Error('a task must carry a status');
      if (assigneeId !== null && assigneeGrantId !== null) throw new Error('a task has one assignee, a member or an agent');
    }
    if (authorGrantId !== null && !isReply) throw new Error('an agent writes a reply, never a comment or task');

    if (resolvedById !== null && resolvedAt === null) {
      throw new Error('resolvedById requires resolvedAt');
    }

    this._kind = kind;
    this._body = body;
    this._status = status;
    this._assigneeId = assigneeId;
    this._assigneeGrantId = assigneeGrantId;
    this._dueDate = dueDate === null ? null : new Date(dueDate);
    this._resolvedAt = resolvedAt === null ? null : new Date(resolvedAt);
    this._resolvedById = resolvedById;
    this._anchor = anchor;
    this._timestamps = timestamps;
    this._suggestion = suggestion === null ? null : { ...suggestion };
    this._loaded = { updatedAt: this.updatedAt, lineHint: this._anchor?.lineHint ?? null };
  }

  /** @returns Whether this item is a thread root (has an anchor, may be a task). */
  isRoot(): boolean {
    return this.parentId === null;
  }

  /** @returns Whether this item is a reply. */
  isReply(): boolean {
    return this.parentId !== null;
  }

  /** @returns Whether this item is a task. */
  isTask(): boolean {
    return this._kind === 'task';
  }

  /** @returns Whether this item is a pure comment. */
  isComment(): boolean {
    return this._kind === 'comment';
  }

  /** @returns Whether this item is a suggested change, which is accepted or rejected rather than resolved. */
  isSuggestion(): boolean {
    return this._kind === 'suggestion';
  }

  /** @returns The suggested change, its origin and its stored outcome; null for every other kind. */
  get suggestion(): SuggestionDetails | null {
    return this._suggestion === null ? null : { ...this._suggestion };
  }

  /**
   * Where the suggestion's decision stands. One whose file was deleted, or a binary one whose staged file
   * is gone, is outdated whatever is stored: nothing is left to apply it to, or nothing to apply.
   *
   * @returns The outcome, or null for every other kind.
   */
  get outcome(): SuggestionOutcome | null {
    if (this._suggestion === null) return null;
    const { operation, outcome, targetFileNodeId, assetId } = this._suggestion;
    const lostFile = TEXT_OPERATIONS.has(operation) ? this.documentId === null : operation === 'REPLACE_BINARY' && targetFileNodeId === null;
    // A staged file lives a day; once it is gone the suggestion has nothing left to put in place.
    const lostBytes = BINARY_OPERATIONS.has(operation) && assetId === null;
    return lostFile || lostBytes ? 'OUTDATED' : outcome;
  }

  /** @returns Whether this item currently carries a resolution stamp. */
  isResolved(): boolean {
    return this._resolvedAt !== null;
  }

  /** @returns The item kind. */
  get kind(): ReviewItemKind {
    return this._kind;
  }

  /** @returns The body text. */
  get body(): string {
    return this._body;
  }

  /** @returns The task status, or null for pure comments. */
  get status(): ReviewItemStatus | null {
    return this._status;
  }

  /** @returns The assignee id, or null. */
  get assigneeId(): UserId | null {
    return this._assigneeId;
  }

  /** @returns The grant of the agent a task is assigned to, or null. */
  get assigneeGrantId(): AgentGrantId | null {
    return this._assigneeGrantId;
  }

  /** @returns A defensive copy of the due date, or null. */
  get dueDate(): Date | null {
    return this._dueDate === null ? null : new Date(this._dueDate);
  }

  /** @returns A defensive copy of the resolution timestamp, or null. */
  get resolvedAt(): Date | null {
    return this._resolvedAt === null ? null : new Date(this._resolvedAt);
  }

  /** @returns The resolver id, or null. */
  get resolvedById(): UserId | null {
    return this._resolvedById;
  }

  /** @returns The anchor (root items only), or null. */
  get anchor(): ReviewAnchor | null {
    return this._anchor;
  }

  /** @returns A defensive copy of the creation date. */
  get createdAt(): Date {
    return new Date(this._timestamps.createdAt);
  }

  /** @returns A defensive copy of the last-update date. */
  get updatedAt(): Date {
    return new Date(this._timestamps.updatedAt);
  }

  /** The version and line hint this object was built with, which a store compares with what it holds. */
  get loaded(): ReviewItemVersion {
    return { updatedAt: new Date(this._loaded.updatedAt), lineHint: this._loaded.lineHint };
  }

  /**
   * Replaces the body text.
   *
   * @param body - The new, non-empty body.
   * @throws {Error} If `body` is empty.
   * @throws {ReviewOperationInvalidError} If this item is a suggestion or an agent's reply.
   */
  editBody(body: string): void {
    if (this.authorGrantId !== null) throw new ReviewOperationInvalidError("an agent's reply is not edited");
    if (this.isSuggestion()) throw new ReviewOperationInvalidError('a suggestion is replaced, not edited');
    if (body.trim().length === 0) {
      throw new Error('review body must be non-empty');
    }
    this._body = body;
    this._touch();
  }

  /**
   * Promotes a comment to a task, defaulting its status to `open`.
   *
   * @throws {ReviewOperationInvalidError} If this is a reply or already a task.
   */
  convertToTask(): void {
    if (this.isReply()) throw new ReviewOperationInvalidError('a reply cannot become a task');
    if (this.isTask()) throw new ReviewOperationInvalidError('item is already a task');
    if (this.isSuggestion()) throw new ReviewOperationInvalidError('a suggestion cannot become a task');
    this._kind = 'task';
    this._status = 'open';
    // A promoted comment starts as an OPEN task, so drop any resolution stamp it
    // carried as a resolved comment — otherwise it reads as resolved-yet-open and
    // vanishes from the default (unresolved) list.
    this._clearResolved();
    this._touch();
  }

  /**
   * Reverts a task to a plain comment, clearing status, assignee, due date, and
   * any resolution stamp.
   *
   * @throws {ReviewOperationInvalidError} If this item is not a task.
   */
  convertToComment(): void {
    if (!this.isTask()) throw new ReviewOperationInvalidError('item is not a task');
    this._kind = 'comment';
    this._status = null;
    this._assigneeId = null;
    this._assigneeGrantId = null;
    this._dueDate = null;
    this._clearResolved();
    this._touch();
  }

  /**
   * Sets (or clears) the assignee and optional due date of a task.
   *
   * @param assigneeId - The assignee, or null to clear.
   * @param dueDate - The due date, or null to clear.
   * @param assigneeGrantId - The grant of the agent to assign it to instead of a member.
   * @throws {ReviewOperationInvalidError} If this item is not a task, or both a member and an agent are named.
   */
  assign(assigneeId: UserId | null, dueDate: Date | null, assigneeGrantId: AgentGrantId | null = null): void {
    if (!this.isTask()) throw new ReviewOperationInvalidError('only a task can be assigned');
    if (assigneeId !== null && assigneeGrantId !== null) {
      throw new ReviewOperationInvalidError('a task is assigned to a member or to an agent, not both');
    }
    this._assigneeId = assigneeId;
    this._assigneeGrantId = assigneeGrantId;
    this._dueDate = dueDate === null ? null : new Date(dueDate);
    this._touch();
  }

  /**
   * Sets a task's lifecycle status — the sole resolution path for tasks. A
   * resolved/wontfix status stamps the resolution; reopening clears it.
   *
   * @param status - The target status.
   * @param resolverId - The acting user, recorded when the status resolves the task.
   * @throws {ReviewOperationInvalidError} If this item is not a task.
   */
  setStatus(status: ReviewItemStatus, resolverId: UserId | null): void {
    if (!this.isTask()) throw new ReviewOperationInvalidError('only a task has a status');
    this._status = status;
    if (isResolvedStatus(status)) {
      this._stampResolved(resolverId);
    } else {
      this._clearResolved();
    }
    this._touch();
  }

  /**
   * Resolves a comment thread — the resolution path for comments only. Idempotent
   * under concurrent resolve (a second call keeps the original stamp).
   *
   * @param resolverId - The acting user.
   * @throws {ReviewOperationInvalidError} If this item is a task (resolve via status).
   */
  resolveAsComment(resolverId: UserId | null): void {
    if (this.isTask()) throw new ReviewOperationInvalidError('a task is resolved via its status');
    if (this.isSuggestion()) throw new ReviewOperationInvalidError('a suggestion is accepted or rejected, not resolved');
    if (this.isResolved()) return;
    this._stampResolved(resolverId);
    this._touch();
  }

  /**
   * Reopens a resolved comment thread, clearing its resolution stamp — the inverse of
   * {@link resolveAsComment}. Idempotent (reopening an already-open thread is a no-op).
   *
   * @throws {ReviewOperationInvalidError} If this item is a task (reopen via status).
   */
  reopenAsComment(): void {
    if (this.isTask()) throw new ReviewOperationInvalidError('a task is reopened via its status');
    if (this.isSuggestion()) throw new ReviewOperationInvalidError('a suggestion is accepted or rejected, not reopened');
    if (!this.isResolved()) return;
    this._clearResolved();
    this._touch();
  }

  /**
   * Manually reattaches a root item to a new passage, returning it to `located`.
   *
   * @param anchor - The new anchor.
   * @throws {ReviewOperationInvalidError} If this item is a reply or a suggestion.
   * @throws {Error} If the anchor's passage is empty.
   */
  reanchor(anchor: ReviewAnchor): void {
    if (this.isReply()) throw new ReviewOperationInvalidError('a reply has no anchor');
    if (this.isSuggestion()) throw new ReviewOperationInvalidError('a suggestion is replaced, not moved to other text');
    if (anchor.quote?.exact === '') throw new Error('anchor quote.exact must be non-empty');
    this._anchor = anchor.located();
    this._touch();
  }

  /**
   * Degrades the anchor to its enclosing section (the passage was lost).
   *
   * @param sectionId - The enclosing section symbol id.
   * @throws {ReviewOperationInvalidError} If this item has no anchor.
   */
  degradeToSection(sectionId: string): void {
    if (this._anchor === null) throw new ReviewOperationInvalidError('item has no anchor');
    this._anchor = this._anchor.toSection(sectionId);
    this._touch();
  }

  /**
   * Marks the anchor detached (neither passage nor section resolves).
   *
   * @throws {ReviewOperationInvalidError} If this item has no anchor.
   */
  detachAnchor(): void {
    if (this._anchor === null) throw new ReviewOperationInvalidError('item has no anchor');
    this._anchor = this._anchor.detached();
    this._touch();
  }

  /**
   * Claims an open suggestion for the accept that is about to apply it.
   *
   * @param now - When the accept started; it becomes the item's version.
   * @throws {ReviewOperationInvalidError} If this item is not an open suggestion.
   */
  startAccepting(now: Date): void {
    if (this._suggestion === null || this.outcome !== 'OPEN') {
      throw new ReviewOperationInvalidError('only an open suggestion can be accepted');
    }
    this._suggestion = { ...this._suggestion, outcome: 'ACCEPTING' };
    this._stampVersion(now);
  }

  /**
   * Opens a claimed suggestion again: its accept is known to have changed nothing.
   *
   * @param now - When that was found; it becomes the item's version.
   * @throws {ReviewOperationInvalidError} If this item is not a suggestion being accepted.
   */
  stopAccepting(now: Date): void {
    if (this._suggestion === null || this.outcome !== 'ACCEPTING') {
      throw new ReviewOperationInvalidError('only a suggestion being accepted can be opened again');
    }
    this._suggestion = { ...this._suggestion, outcome: 'OPEN' };
    this._stampVersion(now);
  }

  /**
   * Records that the suggestion no longer fits its document. It stays until its agent replaces or
   * withdraws it, or a person rejects it.
   *
   * @param now - When that was found; it becomes the item's version.
   * @throws {ReviewOperationInvalidError} If this item is not a suggestion.
   */
  markOutdated(now: Date): void {
    if (this._suggestion === null) throw new ReviewOperationInvalidError('only a suggestion becomes outdated');
    if (this._suggestion.outcome === 'OUTDATED') return;
    this._suggestion = { ...this._suggestion, outcome: 'OUTDATED' };
    this._stampVersion(now);
  }

  /**
   * Re-measures the anchor's line hint. The hint is a DERIVED coordinate — the line the anchor's
   * relative position currently resolves to — captured when the item was created and otherwise never
   * refreshed, which made it drift further from the truth with every edit to the document. Refreshing
   * it changes nothing a user authored, so unlike every other mutator here this one deliberately does
   * NOT touch `updatedAt`: a housekeeping re-measurement must not make an untouched comment look
   * freshly edited, nor churn the column on every write-back.
   *
   * @param lineHint - The newly measured 1-based line number.
   * @returns True when the stored hint actually changed (the caller need only persist those).
   * @throws {ReviewOperationInvalidError} If this item has no anchor.
   */
  refreshAnchorLineHint(lineHint: number): boolean {
    if (this._anchor === null) throw new ReviewOperationInvalidError('item has no anchor');
    if (this._anchor.lineHint === lineHint) return false;
    this._anchor = this._anchor.withLineHint(lineHint);
    return true;
  }

  /** Single writer of the resolution stamp (shared by task-status and comment-resolve paths). */
  private _stampResolved(resolverId: UserId | null): void {
    this._resolvedAt = new Date();
    this._resolvedById = resolverId;
  }

  /** Single clearer of the resolution stamp. */
  private _clearResolved(): void {
    this._resolvedAt = null;
    this._resolvedById = null;
  }

  /** Stamps a new version. Clocks of two servers may differ, and a version never predates the item. */
  private _stampVersion(now: Date): void {
    const { createdAt } = this._timestamps;
    this._timestamps = new Timestamps(createdAt, now < createdAt ? createdAt : now);
  }

  /** Re-stamps the last-update timestamp, preserving creation time; always later, so two changes never share a version. */
  private _touch(): void {
    const next = Math.max(Date.now(), this._timestamps.updatedAt.getTime() + 1);
    this._timestamps = new Timestamps(this._timestamps.createdAt, new Date(next));
  }
}
