import { DeadlineExceededError } from '../../errors/content/deadline-exceeded';
import type { LiveDocumentGateway, LiveRange, LiveTextDocument } from '../../ports/live/live-document-gateway';
import type { RevisionJournalStore } from '../../ports/live/revision-journal-store';
import type {
  ApplySuggestionsRequest,
  ApplySuggestionsResult,
  FollowingRange,
  SuggestionApplication,
  SuggestionApplicationOutcome,
} from '../../ports/storage/collaborative-document-service';
import type { Clock } from '../../ports/time/clock';
import { expectedTextHolds } from '../../text/carry-over';
import type { Result } from '../../types/result';

/** The live side applying suggestions uses. */
export interface ApplySuggestionsDependencies {
  /** The version after the change; the change itself is journaled as it lands, by its attribution. */
  readonly journal: Pick<RevisionJournalStore, 'current'>;
  /** The live text. */
  readonly gateway: LiveDocumentGateway;
  /** Decides whether the deadline passed. */
  readonly clock: Clock;
}

/** A change whose text is where it was, by its position in the request. */
interface FittingChange {
  readonly index: number;
  readonly range: LiveRange;
}

/** Tells whether two changes reach into the same text; ones that only touch do not. */
function overlaps(a: LiveRange, b: LiveRange): boolean {
  return a.from < b.to && b.from < a.to;
}

/** Orders changes as they stand in the document; ones at the same spot stay in the order of the request. */
function byPlace(a: FittingChange, b: FittingChange): number {
  return a.range.from - b.range.from || a.range.to - b.range.to || a.index - b.index;
}

/**
 * Applies the changes whose text is still there, all found before the first one changes anything, so that
 * a change never moves or widens the place of the next. Of two that reach into the same text only the
 * first one listed is applied. What each one put in is anchored so it can be undone.
 */
function applyFitting(live: LiveTextDocument, items: readonly SuggestionApplication[]): SuggestionApplicationOutcome[] {
  const text = live.text();
  const ranges = items.map(({ anchor }) => live.resolve(anchor));
  const fitting: FittingChange[] = [];
  const crossed = new Set<number>();
  for (const [index, range] of ranges.entries()) {
    if (range === null || !expectedTextHolds(text, range, items[index].expected)) continue;
    if (fitting.some((earlier) => overlaps(earlier.range, range))) crossed.add(index);
    else fitting.push({ index, range });
  }

  fitting.sort(byPlace);
  // From the end, so the places before a change stay where they were found.
  for (const { index, range } of fitting.toReversed()) live.replace(range, items[index].replacement);
  const applied = new Map<number, FollowingRange>();
  let moved = 0;
  for (const { index, range } of fitting) {
    const from = range.from + moved;
    const { length } = items[index].replacement;
    applied.set(index, live.anchorFor({ from, to: from + length }));
    moved += length - (range.to - range.from);
  }

  return items.map(({ id, anchor, expected }, index) => {
    const range = applied.get(index);
    if (range !== undefined) return { id, status: 'applied', range, replaced: expected };
    // What another change of the request left there, or else what stood there all along.
    const place = crossed.has(index) ? live.resolve(anchor) : ranges[index];
    return { id, status: 'changed', current: place === null ? null : (crossed.has(index) ? live.text() : text).slice(place.from, place.to) };
  });
}

/** Applies the changes that still match in one transaction, unless the deadline passes first. */
async function applyMatching(
  deps: ApplySuggestionsDependencies,
  request: ApplySuggestionsRequest,
): Promise<Result<ApplySuggestionsResult, DeadlineExceededError>> {
  const { gateway, journal, clock } = deps;
  const { document, attribution, items, deadline } = request;
  const late = (): boolean => clock.now().getTime() > deadline.getTime();
  return gateway.exclusive(document, async () => {
    if (late()) return { success: false, error: new DeadlineExceededError() };
    // Loading a dormant document takes time, so the deadline is looked at again before anything changes.
    const outcomes = await gateway.transact(document, attribution, (live) => {
      return late() ? null : applyFitting(live, items);
    });
    if (outcomes === null) return { success: false, error: new DeadlineExceededError() };
    const version = await journal.current(document, clock.now());
    return { success: true, value: { version: version.value, outcomes } };
  });
}

/**
 * Applies accepted suggestions to a live document, loading it when nobody has it open: all that still
 * match in one change attributed to the person who accepted them, never any of them partly. Each answer
 * says where the new text is and what it replaced, which is all that undoing it needs.
 */
export class ApplySuggestionsUseCase {
  /**
   * @param deps - The journal, the gateway and the clock.
   */
  constructor(private readonly deps: ApplySuggestionsDependencies) {}

  /**
   * Applies the suggestions.
   *
   * @param request - The document, the person, the suggestions and the deadline.
   * @returns One outcome per suggestion, or "deadline exceeded" with nothing applied.
   * @throws {Error} When the document cannot be loaded, or on a storage failure.
   */
  async execute(request: ApplySuggestionsRequest): Promise<Result<ApplySuggestionsResult, DeadlineExceededError>> {
    return applyMatching(this.deps, request);
  }
}

/**
 * Takes back changes a person accepted a moment ago: each accepted text that nobody touched since makes
 * way for what it replaced. Texts put back at the same spot stand in the order the changes are listed.
 */
export class UndoAcceptedChangesUseCase {
  /**
   * @param deps - The journal, the gateway and the clock.
   */
  constructor(private readonly deps: ApplySuggestionsDependencies) {}

  /**
   * Takes the changes back.
   *
   * @param request - The document, the person, the accepted changes in the order they were made, and the
   *   deadline.
   * @returns One outcome per change in the order given, or "deadline exceeded" with nothing changed.
   * @throws {Error} When the document cannot be loaded, or on a storage failure.
   */
  async execute(request: ApplySuggestionsRequest): Promise<Result<ApplySuggestionsResult, DeadlineExceededError>> {
    return applyMatching(this.deps, request);
  }
}
