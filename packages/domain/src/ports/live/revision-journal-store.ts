import type { JournaledEdit } from '../../text/journaled-edit';
import type { ContentVersion } from '../../value-objects/live/content-version';
import type { Revision } from '../../value-objects/live/revision';
import type { LiveDocumentKey, RevisionAuthor } from '../storage/collaborative-document-service';

/** One change to a live document as the collaboration server saw it land. */
export interface JournalChange {
  /** Who made it. An agent's change is one edit batch and always forms a revision of its own. */
  readonly author: RevisionAuthor;
  /** Its edits with what they removed, in the coordinates of the text before it, ordered and not overlapping. */
  readonly edits: readonly JournaledEdit[];
}

/** The revisions since a version, or a note that the journal does not reach back that far. */
export type JournalSince =
  | {
      /** The journal covers the version asked for. */
      readonly kind: 'revisions';
      /** The current version. */
      readonly version: ContentVersion;
      /** The revisions after the version asked for, in order. */
      readonly revisions: readonly Revision[];
    }
  | {
      /** The version is older than the journal, or was never issued; the caller re-reads. */
      readonly kind: 'too_old';
      /** The current version. */
      readonly version: ContentVersion;
    };

/**
 * The revision journal of live documents: for each, the revisions made while it is kept, with their
 * authors, and the version that covers the content. The store assigns versions itself, atomically, with
 * `ContentVersion.next`, so two changes landing at once never share one or go backwards, and a journal
 * dropped and started again never issues a version it issued before.
 *
 * A person's changes are gathered into one open revision until it closes: on a read (`current`, `since`),
 * on an agent's change, on another author's change, or one second after its first change. Every method is
 * asynchronous, so a store shared by several collaboration processes has the same shape as one in memory.
 */
export interface RevisionJournalStore {
  /**
   * Journals a change. Starts the journal when the document has none.
   *
   * @param document - The live document.
   * @param change - Its author and edits.
   * @param now - When it landed.
   * @returns The version that covers the content with this change in it.
   * @throws {Error} Only on a storage failure.
   */
  append(document: LiveDocumentKey, change: JournalChange, now: Date): Promise<ContentVersion>;

  /**
   * Reads the current version, closing the open revision so the version covers exactly the content read
   * with it. Starts an empty journal at the current time when the document has none.
   *
   * @param document - The live document.
   * @param now - The time of the read.
   * @returns The current version.
   * @throws {Error} Only on a storage failure.
   */
  current(document: LiveDocumentKey, now: Date): Promise<ContentVersion>;

  /**
   * Lists the revisions after a version, closing the open revision first.
   *
   * @param document - The live document.
   * @param version - The version the caller has.
   * @param now - The time of the read.
   * @returns The revisions, or "too old" when the journal does not cover the version.
   * @throws {Error} Only on a storage failure.
   */
  since(document: LiveDocumentKey, version: number, now: Date): Promise<JournalSince>;

  /**
   * Drops a document's journal; its next read starts a new one with a higher version.
   *
   * @param document - The live document.
   * @returns Once the journal is gone.
   * @throws {Error} Only on a storage failure.
   */
  discard(document: LiveDocumentKey): Promise<void>;

  /**
   * Lists the documents that have a journal, for the retention sweep.
   *
   * @returns Their keys.
   * @throws {Error} Only on a storage failure.
   */
  journaled(): Promise<readonly LiveDocumentKey[]>;
}
