import type { TextRange } from '@asciidocollab/asciidoc-core';
import { CollaborativeDocumentUnavailableError } from '../../errors/content/collaborative-document-unavailable';
import type { LiveDocumentGateway } from '../../ports/live/live-document-gateway';
import type { RegionClaimStore } from '../../ports/live/region-claim-store';
import type { RevisionJournalStore } from '../../ports/live/revision-journal-store';
import type { ChangesSince, ContentVersionNumber, DocumentChange, LiveDocumentKey } from '../../ports/storage/collaborative-document-service';
import type { Clock } from '../../ports/time/clock';
import { changedPlaces, linesChanged, linesClaimed, type PlacedRevision } from '../../text/changed-places';
import { TextPlaces } from '../../text/text-anchor';
import type { Result } from '../../types/result';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';

/** Attempts made at reading a document that is typed in during every one of them. */
const MAX_ATTEMPTS = 5;

/** The live side changes are read from. */
export interface ReadChangesSinceDependencies {
  /** What was changed, and by whom. */
  readonly journal: Pick<RevisionJournalStore, 'since' | 'current'>;
  /** The live text, in which lines are counted. */
  readonly gateway: Pick<LiveDocumentGateway, 'transact'>;
  /** The regions agents have claimed. */
  readonly claims: Pick<RegionClaimStore, 'liveFor'>;
  /** Decides which claims count. */
  readonly clock: Clock;
}

/** For whom changes are read. */
export interface ChangesAsker {
  /** Whose own changes are left out; null for nobody's. */
  readonly excludeGrantId: AgentGrantId | null;
  /** The edit session whose claims decide what overlaps, or null for none. */
  readonly sessionId: string | null;
  /** Whether to give the changed lines' text too. */
  readonly withText: boolean;
}

/** Tells whether two spans of lines share one. */
function shareLine(a: TextRange, b: TextRange): boolean {
  return a.from <= b.to && b.from <= a.to;
}

/**
 * Tells what others changed in a live document since a version: who, which lines, and what those lines say
 * now. It is a read; nothing changes in the document. What was there before is not told to anyone.
 */
export class ReadChangesSinceUseCase {
  /**
   * @param deps - The journal, the gateway, the claims and the clock.
   */
  constructor(private readonly deps: ReadChangesSinceDependencies) {}

  /**
   * Reads the changes.
   *
   * @param document - The live document.
   * @param since - The version the asker has.
   * @param asker - Who asks, and for what.
   * @returns The changes in the order of the text; that the version is too far back; or "unavailable" when
   *   typing never paused long enough to read.
   * @throws {Error} When the document cannot be loaded, or on a storage failure.
   */
  async execute(
    document: LiveDocumentKey,
    since: ContentVersionNumber,
    asker: ChangesAsker,
  ): Promise<Result<ChangesSince, CollaborativeDocumentUnavailableError>> {
    const { journal, gateway, claims, clock } = this.deps;
    const held = asker.sessionId === null ? [] : await claims.liveFor(document, clock.now());
    const own = held.filter(({ sessionId }) => sessionId === asker.sessionId);
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const journaled = await journal.since(document, since, clock.now());
      const version = journaled.version.value;
      const tooOld: ChangesSince = { kind: 'too_old', version, overlapsClaim: own.length > 0 };
      if (journaled.kind === 'too_old') return { success: true, value: tooOld };
      if (journaled.revisions.length === 0) return { success: true, value: { kind: 'changes', version, changes: [] } };
      const changes = await gateway.transact(document, null, (live) => {
        const text = live.text();
        const claimed = own.flatMap((claim) => live.resolve(claim.anchor) ?? []);
        return this.describe(text, journaled.revisions, claimed, asker);
      });
      const after = await journal.current(document, clock.now());
      if (!after.equals(journaled.version)) continue;
      return { success: true, value: changes === null ? tooOld : { kind: 'changes', version, changes } };
    }
    return { success: false, error: new CollaborativeDocumentUnavailableError() };
  }

  /** Puts revisions into the words of the asker, or null when there are too many places to name. */
  private describe(
    text: string,
    revisions: readonly PlacedRevision[],
    claimed: readonly TextRange[],
    { excludeGrantId, withText }: ChangesAsker,
  ): DocumentChange[] | null {
    const isOther = ({ grantId }: PlacedRevision['author']): boolean => excludeGrantId === null || grantId?.equals(excludeGrantId) !== true;
    const places = changedPlaces(revisions, isOther);
    if (places === null) return null;
    const spans = linesChanged(text, places.map(({ range }) => range));
    const claimedSpans = linesClaimed(text, claimed);
    const lines = new TextPlaces(text, () => []);
    return places.map(({ author, at }, index) => {
      const span = spans[index];
      const range = withText ? lines.resolve({ kind: 'lines', ...span }) : null;
      return {
        by: author,
        at,
        lines: span,
        text: range === null ? null : text.slice(range.from, range.to),
        overlapsClaim: claimedSpans.some((claim) => shareLine(claim, span)),
      };
    });
  }
}
