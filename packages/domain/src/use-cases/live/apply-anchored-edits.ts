import { withUnixLineEndings, type TextRange } from '@asciidocollab/asciidoc-core';
import { CollaborativeDocumentUnavailableError } from '../../errors/content/collaborative-document-unavailable';
import { DeadlineExceededError } from '../../errors/content/deadline-exceeded';
import type { AgentPresencePublisher } from '../../ports/live/agent-presence-publisher';
import type { LiveDocumentGateway, LiveTextDocument } from '../../ports/live/live-document-gateway';
import type { RegionClaimStore } from '../../ports/live/region-claim-store';
import type { RevisionJournalStore } from '../../ports/live/revision-journal-store';
import type {
  AnchoredEdit,
  AnchoredEditOutcome,
  ApplyAnchoredEditsRequest,
  ApplyAnchoredEditsResult,
  DeletionThreshold,
  HeldChange,
  EditAnchor,
  FollowingRange,
} from '../../ports/storage/collaborative-document-service';
import type { Clock } from '../../ports/time/clock';
import { changedMiddle, expectedTextAtAnchor, expectedTextHolds, removedCharacters } from '../../text/carry-over';
import { textBefore } from '../../text/journaled-edit';
import { TextPlaces } from '../../text/text-anchor';
import type { Result } from '../../types/result';
import type { RegionClaim } from '../../value-objects/live/region-claim';
import { outlineOf } from '../agent/get-file-outline';

/** Attempts made at finding the places in a document that is typed in during every one of them. */
const MAX_ATTEMPTS = 5;

/** The live side direct edits use. */
export interface ApplyAnchoredEditsDependencies {
  /** The revisions made since the version the agent read; the change itself is journaled as it lands. */
  readonly journal: Pick<RevisionJournalStore, 'since' | 'current'>;
  /** The live text. */
  readonly gateway: LiveDocumentGateway;
  /** The regions agents have claimed. */
  readonly claims: Pick<RegionClaimStore, 'liveFor'>;
  /** Where people see the agents, each at the text it changed last. */
  readonly publisher: Pick<AgentPresencePublisher, 'entries' | 'publish'>;
  /** Decides whether the deadline passed and which claims still count. */
  readonly clock: Clock;
}

/** A change whose place was found, with its line breaks as the live text has them. */
interface Change {
  readonly index: number;
  readonly expected: string;
  readonly replacement: string;
}

/** A change with an anchor on the text it expects. */
interface FoundChange extends Change {
  readonly anchor: FollowingRange;
}

/** A change whose text was there when the transaction looked. */
interface CleanChange extends Change {
  readonly range: TextRange;
}

/** What looking for the places of a batch came to. */
type Search =
  | { readonly kind: 'found'; readonly found: readonly FoundChange[]; readonly lost: readonly AnchoredEditOutcome[] }
  | Extract<ApplyAnchoredEditsResult, { kind: 'overlapping' | 'too_old' }>;

function withLiveLineBreaks(anchor: EditAnchor): EditAnchor {
  return anchor.kind === 'occurrence' ? { ...anchor, text: withUnixLineEndings(anchor.text) } : anchor;
}

/** The changes of a batch whose anchors followed the text; no other kind can be found without a version. */
function followed(edits: readonly AnchoredEdit[]): Search {
  const found: FoundChange[] = [];
  const lost: AnchoredEditOutcome[] = [];
  for (const [index, { anchor, expected, replacement }] of edits.entries()) {
    if (anchor.kind === 'followed') {
      found.push({ index, anchor: anchor.anchor, expected: withUnixLineEndings(expected), replacement: withUnixLineEndings(replacement) });
    } else {
      lost.push({ index, status: 'changed', current: null });
    }
  }
  return { kind: 'found', found, lost };
}

/** Finds two changes that share a character, or go to the same spot, where their order would decide. */
function overlapOf(places: readonly { readonly index: number; readonly range: TextRange }[]): readonly [number, number] | null {
  const ordered = places.toSorted((a, b) => a.range.from - b.range.from || a.range.to - b.range.to);
  for (const [position, { index, range }] of ordered.entries()) {
    const next = ordered.at(position + 1);
    if (next === undefined) break;
    const sameSpot = range.from === next.range.from && range.to === next.range.to;
    if (next.range.from < range.to || sameSpot) return index < next.index ? [index, next.index] : [next.index, index];
  }
  return null;
}

/** Whether a removal is larger than a batch may make on its own. */
function exceeds({ percent, chars }: DeletionThreshold, removed: number, documentChars: number): boolean {
  return removed > chars || removed * 100 > percent * documentChars;
}

/**
 * Splits the changes into those whose text is still there and those that must be left out. It decides
 * on the live text alone, inside the transaction that applies them: whatever a person wrote is safe.
 */
function sortOut(
  live: LiveTextDocument,
  text: string,
  found: readonly FoundChange[],
  claims: readonly RegionClaim[],
): { readonly clean: CleanChange[]; readonly refused: AnchoredEditOutcome[] } {
  const clean: CleanChange[] = [];
  const refused: AnchoredEditOutcome[] = [];
  const claimed = claims.flatMap((claim) => {
    const range = live.resolve(claim.anchor);
    return range === null ? [] : [claim.movedTo(range)];
  });
  for (const { index, anchor, expected, replacement } of found) {
    const range = live.resolve(anchor);
    if (range === null || !expectedTextHolds(text, range, expected)) {
      refused.push({ index, status: 'changed', current: range === null ? null : text.slice(range.from, range.to) });
      continue;
    }
    const claim = claimed.find((other) => other.overlaps(range));
    if (claim === undefined) clean.push({ index, range, expected, replacement });
    else refused.push({ index, status: 'claimed', heldBy: claim.heldBy });
  }
  return { clean, refused };
}

/** Anchors changes that wait for a person, with the line each is on. */
function holdBack(live: LiveTextDocument, text: string, clean: readonly CleanChange[]): HeldChange[] {
  const places = new TextPlaces(text, () => []);
  return clean.map(({ index, range }) => ({ index, anchor: live.anchorFor(range), line: places.lineAt(range.from) }));
}

/** Puts the changes in, the last one first, and anchors what is new so that people can be shown it. */
function putIn(live: LiveTextDocument, clean: readonly CleanChange[]): AnchoredEditOutcome[] {
  const ordered = clean.toSorted((a, b) => a.range.from - b.range.from || a.range.to - b.range.to);
  const middles = ordered.map(({ range, expected, replacement }) => {
    const { from, to, insert } = changedMiddle(expected, replacement);
    return { from: range.from + from, to: range.from + to, insert };
  });
  for (const { from, to, insert } of middles.toReversed()) {
    if (to > from || insert !== '') live.replace({ from, to }, insert);
  }
  let shift = 0;
  return ordered.map(({ index }, position) => {
    const { from, to, insert } = middles[position];
    const added = { from: from + shift, to: from + shift + insert.length };
    shift += insert.length - (to - from);
    // The text around a removal is not the agent's, so a removal is a point.
    return { index, status: 'applied', range: to > from || insert !== '' ? live.anchorFor(added) : null };
  });
}

/**
 * Applies an agent's batch to a live document that people may be typing in. Each change is found in the
 * text as the agent read it, carried over everything written since, and made only where the text it
 * expects is still there, word for word. A person's text always wins: a change that no longer matches is
 * reported, never forced.
 */
export class ApplyAnchoredEditsUseCase {
  /**
   * @param deps - The journal, the gateway, the claims and the clock.
   */
  constructor(private readonly deps: ApplyAnchoredEditsDependencies) {}

  /**
   * Applies the batch.
   *
   * @param request - The document, the version the agent read, the changes, how much they may remove,
   *   whether to hold them, whether a person approved them, who they are attributed to and the deadline.
   * @returns What became of each change; or, with nothing applied, that the version is older than the
   *   journal, that the batch is held for a person, that two changes overlap, that the deadline passed, or
   *   "unavailable" when typing never paused long enough to find the places.
   * @throws {Error} When the document cannot be loaded, or on a storage failure.
   */
  async execute(
    request: ApplyAnchoredEditsRequest,
  ): Promise<Result<ApplyAnchoredEditsResult, DeadlineExceededError | CollaborativeDocumentUnavailableError>> {
    const { journal, gateway, claims, clock } = this.deps;
    const { document, attribution, mode, deletionThreshold, hold, approved, deadline } = request;
    const late = (): boolean => clock.now().getTime() > deadline.getTime();
    return gateway.exclusive(document, async () => {
      if (late()) return { success: false, error: new DeadlineExceededError() };
      const search = await this.find(request);
      if (search === null) return { success: false, error: new CollaborativeDocumentUnavailableError() };
      if (search.kind !== 'found') return { success: true, value: search };
      const { grantId } = attribution;
      // Claims keep agents apart; a person, who may have approved the change, is never held up by one.
      const held = grantId === null || approved ? [] : await claims.liveFor(document, clock.now());
      const inTheWay = held.filter((claim) => grantId !== null && !claim.isHeldBy(grantId));

      // Loading a dormant document takes time, so the deadline is looked at again before anything changes.
      const landed = await gateway.transact(document, attribution, (live) => {
        if (late()) return null;
        const text = live.text();
        const { clean, refused } = sortOut(live, text, search.found, inTheWay);
        const failed = [...search.lost, ...refused];
        const applying = mode === 'atomic' && failed.length > 0 ? [] : clean;
        const size = {
          removedChars: applying.reduce((sum, change) => sum + removedCharacters(change.expected, change.replacement), 0),
          documentChars: text.length,
        };
        const overThreshold = deletionThreshold !== null && exceeds(deletionThreshold, size.removedChars, size.documentChars);
        if (applying.length > 0 && (hold || overThreshold)) {
          return { kind: 'held' as const, overThreshold, held: holdBack(live, text, applying), refused: failed, ...size };
        }
        const outcomes = [...failed, ...putIn(live, applying)].toSorted((a, b) => a.index - b.index);
        return { kind: 'evaluated' as const, outcomes, ...size };
      });
      if (landed === null) return { success: false, error: new DeadlineExceededError() };
      if (landed.kind === 'held') return { success: true, value: landed };
      const last = landed.outcomes.findLast((outcome) => outcome.status === 'applied' && outcome.range !== null);
      // The changes are in the document whether or not anyone can be shown where the agent is.
      if (last?.status === 'applied' && last.range !== null) await this.showAt(request, last.range).catch(() => undefined);
      const version = await journal.current(document, clock.now());
      return { success: true, value: { ...landed, version: version.value } };
    });
  }

  /** Moves the agent, in what people see of its sessions on the document, to the text it changed last. */
  private async showAt({ document, attribution }: ApplyAnchoredEditsRequest, anchor: FollowingRange): Promise<void> {
    const { publisher } = this.deps;
    const { grantId } = attribution;
    if (grantId === null) return;
    for (const entry of await publisher.entries()) {
      const here = entry.projectId.equals(document.projectId) && entry.files.some(({ yjsStateId }) => yjsStateId.equals(document.yjsStateId));
      if (here && entry.grantId.equals(grantId)) await publisher.publish({ ...entry, cursor: { yjsStateId: document.yjsStateId, anchor } });
    }
  }

  /**
   * Finds where each change of a batch is now and anchors it there. The revisions and the live text must
   * be of the same moment, so it starts over when someone typed in between; null after too many tries.
   */
  private async find({ document, baseVersion, edits }: ApplyAnchoredEditsRequest): Promise<Search | null> {
    const { journal, gateway, clock } = this.deps;
    if (baseVersion === null) return followed(edits);
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const since = await journal.since(document, baseVersion, clock.now());
      if (since.kind === 'too_old') return { kind: 'too_old', version: since.version.value };
      const revisions = since.revisions.map((revision) => revision.edits);
      const search = await gateway.transact(document, null, (live) => this.locate(live, edits, revisions));
      const after = await journal.current(document, clock.now());
      if (after.equals(since.version)) return search;
    }
    return null;
  }

  /** Finds the changes in the text before the revisions and carries them to the live text. */
  private locate(live: LiveTextDocument, edits: readonly AnchoredEdit[], revisions: Parameters<typeof textBefore>[1]): Search {
    const text = live.text();
    const base = textBefore(text, revisions);
    const places = new TextPlaces(base, () => outlineOf('', base));
    const lost: AnchoredEditOutcome[] = [];
    const placed: (Change & { readonly range: TextRange })[] = [];
    for (const [index, edit] of edits.entries()) {
      const range = edit.anchor.kind === 'followed' ? null : places.resolve(withLiveLineBreaks(edit.anchor));
      if (range === null) lost.push({ index, status: 'changed', current: null });
      else placed.push({ index, range, expected: withUnixLineEndings(edit.expected), replacement: withUnixLineEndings(edit.replacement) });
    }
    const indexes = overlapOf(placed);
    if (indexes !== null) return { kind: 'overlapping', indexes };
    const found: FoundChange[] = [];
    for (const { index, range, expected, replacement } of placed) {
      const check = expectedTextAtAnchor({ range, revisions, live: text, expected });
      if (check.kind === 'holds') found.push({ index, expected, replacement, anchor: live.anchorFor(check.range) });
      else lost.push({ index, status: 'changed', current: check.actual });
    }
    return { kind: 'found', found, lost };
  }
}
