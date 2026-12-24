import { ReviewComment } from '../../entities/review-comment';
import { ReviewCommentId } from '../../value-objects/ids/review-comment-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import { DocumentId } from '../../value-objects/ids/document-id';
import { FileNodeId } from '../../value-objects/ids/file-node-id';
import { UserId } from '../../value-objects/ids/user-id';
import { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import { ReviewItemStatus } from '../../constants/review';

/** Options for listing a document's review items. */
export interface ListByDocumentOptions {
  /** When false, resolved items are omitted (the default view). */
  includeResolved: boolean;
}

/** Filters for the project-wide review item list (the task panel). */
export interface ListByProjectFilters {
  /** Restrict to items assigned to this user. */
  assigneeId?: UserId;
  /** Restrict to items with this task status. */
  status?: ReviewItemStatus;
  /** Restrict to a single document. */
  documentId?: DocumentId;
}

/** A suggestion and the version of it that somebody saw; a decision acts only on exactly that version. */
export interface SuggestionVersion {
  /** The suggestion. */
  readonly id: ReviewCommentId;
  /** Its last-update time when it was seen. */
  readonly updatedAt: Date;
}

/** Which of a project's undecided suggestions to list. */
export interface SuggestionFilters {
  /** Restrict to suggestions made under this grant. */
  readonly grantId?: AgentGrantId;
  /** Restrict to suggestions in this document. */
  readonly documentId?: DocumentId;
  /** Restrict to suggestions of new content for this binary file, which has no document. */
  readonly targetFileNodeId?: FileNodeId;
}

/** What a list of suggestions is ordered and paged by, without the texts, which may be large. */
export interface SuggestionKey {
  /** The suggestion. */
  readonly id: ReviewCommentId;
  /** When it was made. */
  readonly createdAt: Date;
  /** Whether it can be accepted; an outdated one can only be replaced, withdrawn or rejected. */
  readonly open: boolean;
}

/** Up to when suggestions are outdated by age. */
export interface SuggestionExpiry {
  /** Accepts claimed at or before this died with their process: no answer from collab is awaited any more. */
  readonly acceptingSince: Date;
  /** Open suggestions last touched at or before this are too old. */
  readonly untouchedSince: Date;
  /** When the sweep runs; it becomes the version of what it changes. */
  readonly now: Date;
}

/**
 * Persistence port for review items (comments, tasks and suggested changes). Every read and write is
 * tenant-scoped by `projectId`; a caller can never reach another project's items.
 * Deleting a root cascades to its replies and reactions (at the adapter).
 *
 * A comment or task whose file was deleted is gone for every read here. The lists, counts and deletions
 * across a document or project are about comments and tasks: suggestions leave only through a decision,
 * so nothing here clears them in bulk.
 *
 * The suggestion operations that can race are compare-and-set by contract: of two callers deciding the
 * same version of a suggestion exactly one wins, whichever process each runs in.
 */
export interface ReviewCommentRepository {
  /**
   * Persists a new review item.
   *
   * @param comment - The item to insert.
   * @returns A promise that resolves once the item is persisted.
   */
  create(comment: ReviewComment): Promise<void>;

  /**
   * Finds one item by id within a project, or null.
   *
   * @param projectId - The tenant scope.
   * @param id - The item id.
   * @returns The matching item, or null when none exists in the project.
   */
  findById(projectId: ProjectId, id: ReviewCommentId): Promise<ReviewComment | null>;

  /**
   * Lists a document's items (roots + replies, suggestions included) within a project.
   *
   * @param projectId - The tenant scope.
   * @param documentId - The document to list.
   * @param options - Whether resolved items are included.
   * @returns The document's items (roots and replies) in the project.
   */
  listByDocument(
    projectId: ProjectId,
    documentId: DocumentId,
    options: ListByDocumentOptions,
  ): Promise<ReviewComment[]>;

  /**
   * Lists a project's comments and tasks with their replies across documents, optionally filtered.
   *
   * @param projectId - The tenant scope.
   * @param filters - Optional assignee/status/document filters.
   * @returns The project's matching items across documents.
   */
  listByProject(projectId: ProjectId, filters: ListByProjectFilters): Promise<ReviewComment[]>;

  /**
   * Stores a changed item, but only over the version it was read in (`comment.loaded`, line hint
   * included), in one atomic step: of two people changing the same item at once, the later one cannot
   * undo the earlier one's change without having seen it.
   *
   * @param comment - The changed item.
   * @returns True when stored; false when the item changed or was deleted since it was read.
   * @throws {Error} Only on a storage failure.
   */
  update(comment: ReviewComment): Promise<boolean>;

  /**
   * Deletes one item within a project (a root cascades to its thread + reactions).
   *
   * @param projectId - The tenant scope.
   * @param id - The item to delete.
   * @returns A promise that resolves once the item (and its thread) is removed.
   */
  delete(projectId: ProjectId, id: ReviewCommentId): Promise<void>;

  /**
   * Deletes every comment and task on a document within a project.
   *
   * @param projectId - The tenant scope.
   * @param documentId - The document to clear.
   * @returns The number of items removed.
   */
  deleteByDocument(projectId: ProjectId, documentId: DocumentId): Promise<number>;

  /**
   * Deletes every comment and task across a project.
   *
   * @param projectId - The tenant scope.
   * @returns The number of items removed.
   */
  deleteByProject(projectId: ProjectId): Promise<number>;

  /**
   * Counts every comment, task and reply on a document within a project (for the optimistic bulk-delete guard).
   *
   * @param projectId - The tenant scope.
   * @param documentId - The document to count.
   * @returns The live item count.
   */
  countByDocument(projectId: ProjectId, documentId: DocumentId): Promise<number>;

  /**
   * Counts every comment, task and reply across a project (for the optimistic bulk-delete guard).
   *
   * @param projectId - The tenant scope.
   * @returns The live item count.
   */
  countByProject(projectId: ProjectId): Promise<number>;

  /**
   * Stores a re-measured line hint without making the item look edited: only the hint changes, and only
   * while the stored item is still the version that was read. A hint is a convenience, so losing a race
   * against a real change is not an error.
   *
   * @param comment - The item with its new hint.
   * @returns True when the hint was stored; false when the item changed or was deleted meanwhile.
   * @throws {Error} Only on a storage failure.
   */
  saveLineHint(comment: ReviewComment): Promise<boolean>;

  /**
   * Claims open suggestions for an accept: each listed one that is still open in the listed version
   * becomes `ACCEPTING`, atomically per suggestion.
   *
   * @param projectId - The tenant scope.
   * @param versions - The suggestions and the versions the reviewer saw.
   * @param now - When the accept started.
   * @returns The claimed suggestions in the order listed; the rest changed, are taken or are gone.
   * @throws {Error} Only on a storage failure.
   */
  claimForAccept(projectId: ProjectId, versions: readonly SuggestionVersion[], now: Date): Promise<ReviewComment[]>;

  /**
   * Deletes suggestions this caller claimed and applied, with their threads.
   *
   * @param projectId - The tenant scope.
   * @param ids - Claimed suggestions whose change is in the document.
   * @returns Resolves once they are gone; one no longer claimed stays.
   * @throws {Error} Only on a storage failure.
   */
  deleteAccepted(projectId: ProjectId, ids: readonly ReviewCommentId[]): Promise<void>;

  /**
   * Marks suggestions this caller claimed but could not apply as outdated.
   *
   * @param projectId - The tenant scope.
   * @param ids - Claimed suggestions whose text did not match, or whose accept has no known outcome.
   * @param now - When that was found.
   * @returns Resolves once stored; one no longer claimed stays as it is.
   * @throws {Error} Only on a storage failure.
   */
  markAcceptOutdated(projectId: ProjectId, ids: readonly ReviewCommentId[], now: Date): Promise<void>;

  /**
   * Opens suggestions this caller claimed again, for an accept that is known to have changed nothing.
   *
   * @param projectId - The tenant scope.
   * @param ids - Claimed suggestions whose document could not be reached.
   * @param now - When that was found.
   * @returns Resolves once stored; one no longer claimed stays as it is.
   * @throws {Error} Only on a storage failure.
   */
  reopenClaimed(projectId: ProjectId, ids: readonly ReviewCommentId[], now: Date): Promise<void>;

  /**
   * Deletes undecided suggestions, open or outdated, that a person rejects or their agent withdraws.
   * One being accepted right now, or in another version than listed, stays.
   *
   * @param projectId - The tenant scope.
   * @param versions - The suggestions and the versions the caller saw.
   * @param grantId - Only suggestions made under this grant, or null for anyone's.
   * @returns The deleted suggestions in the order listed.
   * @throws {Error} Only on a storage failure.
   */
  closeSuggestions(projectId: ProjectId, versions: readonly SuggestionVersion[], grantId: AgentGrantId | null): Promise<ReviewComment[]>;

  /**
   * Loads suggestions by id within a project.
   *
   * @param projectId - The tenant scope.
   * @param ids - The suggestions to load.
   * @returns Those found, in the order asked for.
   * @throws {Error} Only on a storage failure.
   */
  findSuggestions(projectId: ProjectId, ids: readonly ReviewCommentId[]): Promise<ReviewComment[]>;

  /**
   * Lists the keys of a project's undecided suggestions, open and outdated, for ordering and paging. One
   * that is being accepted right now is left out.
   *
   * @param projectId - The tenant scope.
   * @param filters - Which of them.
   * @returns The keys, oldest first.
   * @throws {Error} Only on a storage failure.
   */
  listSuggestionKeys(projectId: ProjectId, filters: SuggestionFilters): Promise<SuggestionKey[]>;

  /**
   * Counts a project's open suggestions: those that can still be accepted.
   *
   * @param projectId - The tenant scope.
   * @param grantId - Only those made under this grant, or null for all.
   * @returns How many are open.
   * @throws {Error} Only on a storage failure.
   */
  countOpenSuggestions(projectId: ProjectId, grantId: AgentGrantId | null): Promise<number>;

  /**
   * Lists what was replied in the given threads, whatever their first item is. A suggestion's thread
   * outlives its file with the suggestion; a comment's or task's goes with its file.
   *
   * @param projectId - The tenant scope.
   * @param rootIds - The first items of the threads.
   * @returns The replies, oldest first.
   * @throws {Error} Only on a storage failure.
   */
  listReplies(projectId: ProjectId, rootIds: readonly ReviewCommentId[]): Promise<ReviewComment[]>;

  /**
   * Counts the suggestions answering a comment or task that may still change a document: open ones and
   * those being accepted right now.
   *
   * @param projectId - The tenant scope.
   * @param threadId - The comment or task.
   * @returns How many there are.
   * @throws {Error} Only on a storage failure.
   */
  countOpenAnswers(projectId: ProjectId, threadId: ReviewCommentId): Promise<number>;

  /**
   * Marks suggestions as outdated by age: accepts that died with their process, and open suggestions
   * nobody touched for long. Atomic per suggestion against every other change.
   *
   * @param expiry - Up to when each counts as too old.
   * @returns The suggestions this call changed.
   * @throws {Error} Only on a storage failure.
   */
  expireBefore(expiry: SuggestionExpiry): Promise<ReviewComment[]>;

  /**
   * Removes the comments and tasks whose file was deleted, with their replies. Suggestions outlive their
   * file and stay, with what was replied to them.
   *
   * @returns How many rows were removed, not counting replies that went with their root.
   * @throws {Error} Only on a storage failure.
   */
  deleteWithoutDocument(): Promise<number>;
}
