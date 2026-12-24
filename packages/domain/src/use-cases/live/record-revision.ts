import type { RevisionJournalStore } from '../../ports/live/revision-journal-store';
import type { LiveDocumentKey, RevisionAuthor } from '../../ports/storage/collaborative-document-service';
import type { Clock } from '../../ports/time/clock';
import type { JournaledEdit } from '../../text/journaled-edit';
import type { ContentVersion } from '../../value-objects/live/content-version';

/** A change the live editor saw land, with who made it. */
export interface RecordedChange {
  /** The live document. */
  readonly document: LiveDocumentKey;
  /**
   * The person typing, or the agent whose edit batch it is; null for a change nobody can be named for
   * (a reference rewrite, a git landing), which restarts the journal.
   */
  readonly author: RevisionAuthor | null;
  /** The edits with what they removed, in the coordinates of the text before the change. */
  readonly edits: readonly JournaledEdit[];
}

/**
 * Journals every change to a live document as it lands, so agents can be told what changed since the
 * version they read and their edits can be carried over it. A person's typing within a second gathers
 * into one revision; an agent's edit batch is one revision of its own. A change without an author
 * cannot be told to an agent, so it drops the journal: every version issued before it is then too old,
 * and agents re-read instead of carrying their edits over a change the journal does not hold.
 */
export class RecordRevisionUseCase {
  /**
   * @param journal - Where every change is appended and versioned.
   * @param clock - The time each change is recorded at.
   */
  constructor(
    private readonly journal: RevisionJournalStore,
    private readonly clock: Clock,
  ) {}

  /**
   * Journals one change.
   *
   * @param change - The document, author and edits.
   * @returns The version that covers the content with the change in it, or null when the journal was dropped.
   * @throws {Error} Only on a storage failure.
   */
  async execute(change: RecordedChange): Promise<ContentVersion | null> {
    if (change.author === null) {
      await this.journal.discard(change.document);
      return null;
    }
    return this.journal.append(change.document, { author: change.author, edits: change.edits }, this.clock.now());
  }
}
