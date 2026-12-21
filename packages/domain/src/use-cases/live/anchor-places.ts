import { CollaborativeDocumentUnavailableError } from '../../errors/content/collaborative-document-unavailable';
import type { LiveDocumentGateway, LiveTextDocument } from '../../ports/live/live-document-gateway';
import type { JournalSince, RevisionJournalStore } from '../../ports/live/revision-journal-store';
import type {
  AnchoredPlace,
  AnchorPlacesRequest,
  AnchorPlacesResult,
  PlaceToFollow,
} from '../../ports/storage/collaborative-document-service';
import type { Clock } from '../../ports/time/clock';
import { expectedTextAtAnchor, type TextEdit } from '../../text/carry-over';
import type { Result } from '../../types/result';

/** Attempts made before giving up on a document whose text changes under every one of them. */
const MAX_ATTEMPTS = 5;

/** The live side making anchors uses. */
export interface AnchorPlacesDependencies {
  /** The revisions made since the places were read. */
  readonly journal: Pick<RevisionJournalStore, 'since' | 'current'>;
  /** The live text. */
  readonly gateway: LiveDocumentGateway;
  /** The time of the read. */
  readonly clock: Clock;
}

/** Carries one place to the live text and anchors it when its text is still there. */
function anchorPlace(live: LiveTextDocument, text: string, place: PlaceToFollow, revisions: readonly (readonly TextEdit[])[]): AnchoredPlace {
  const check = expectedTextAtAnchor({ range: place, revisions, live: text, expected: place.expected });
  if (check.kind === 'holds') return { status: 'anchored', anchor: live.anchorFor(check.range) };
  return { status: 'changed', current: check.kind === 'mismatch' ? check.actual : null };
}

/**
 * Turns places somebody read in a document into anchors that follow them through later edits. It is a
 * read: nothing changes in the document. The revisions since the version read and the text must match
 * exactly, so when a person typed in between it starts over.
 */
export class AnchorPlacesUseCase {
  /**
   * @param deps - The journal, the gateway and the clock.
   */
  constructor(private readonly deps: AnchorPlacesDependencies) {}

  /**
   * Anchors the places.
   *
   * @param request - The document, the version the places were read at, and the places.
   * @returns One outcome per place, "too old" when the journal does not reach back to the version, or
   *   "unavailable" when typing never paused long enough.
   * @throws {Error} When the document cannot be loaded, or on a storage failure.
   */
  async execute(request: AnchorPlacesRequest): Promise<Result<AnchorPlacesResult, CollaborativeDocumentUnavailableError>> {
    const { journal, gateway, clock } = this.deps;
    const { document, baseVersion, places } = request;
    return gateway.exclusive(document, async () => {
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
        const since: JournalSince = await journal.since(document, baseVersion, clock.now());
        if (since.kind === 'too_old') return { success: true, value: { kind: 'too_old', version: since.version.value } };
        const revisions = since.revisions.map((revision) => revision.edits);
        const anchored = await gateway.transact(document, null, (live) => {
          const text = live.text();
          return places.map((place) => anchorPlace(live, text, place, revisions));
        });
        const after = await journal.current(document, clock.now());
        if (after.equals(since.version)) return { success: true, value: { kind: 'evaluated', places: anchored } };
      }
      return { success: false, error: new CollaborativeDocumentUnavailableError() };
    });
  }
}
