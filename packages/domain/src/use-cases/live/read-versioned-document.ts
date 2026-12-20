import { CollaborativeDocumentUnavailableError } from '../../errors/content/collaborative-document-unavailable';
import type { LiveDocumentGateway } from '../../ports/live/live-document-gateway';
import type { RevisionJournalStore } from '../../ports/live/revision-journal-store';
import type { LiveDocumentKey, VersionedContent } from '../../ports/storage/collaborative-document-service';
import type { Clock } from '../../ports/time/clock';
import type { Result } from '../../types/result';

/** Reads made before giving up on a document whose text changes under every one of them. */
const MAX_ATTEMPTS = 5;

/** The live side a versioned read uses. */
export interface ReadVersionedDocumentDependencies {
  /** The revision journal, whose version covers the text. */
  readonly journal: RevisionJournalStore;
  /** The live text. */
  readonly gateway: LiveDocumentGateway;
  /** The time of the read. */
  readonly clock: Clock;
}

/**
 * Reads a live document's text with the version that covers exactly that text. Runs alone on the
 * document (no agent edit lands meanwhile); it closes the open revision, reads the text, and reads the
 * version again: when a person typed in between, the two versions differ and it reads again, so the pair
 * it answers always matches. A dormant document is loaded for the read.
 */
export class ReadVersionedDocumentUseCase {
  /**
   * @param deps - The journal, the gateway and the clock.
   */
  constructor(private readonly deps: ReadVersionedDocumentDependencies) {}

  /**
   * Reads the document.
   *
   * @param document - The live document; the caller has checked it belongs to the project.
   * @returns The text and its version, or "unavailable" when typing never paused long enough to read.
   * @throws {Error} When the document cannot be loaded, or on a storage failure.
   */
  async execute(document: LiveDocumentKey): Promise<Result<VersionedContent, CollaborativeDocumentUnavailableError>> {
    const { journal, gateway, clock } = this.deps;
    return gateway.exclusive(document, async () => {
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
        const before = await journal.current(document, clock.now());
        const content = await gateway.transact(document, null, (live) => live.text());
        const after = await journal.current(document, clock.now());
        if (after.equals(before)) return { success: true, value: { content, version: after.value } };
      }
      return { success: false, error: new CollaborativeDocumentUnavailableError() };
    });
  }
}
