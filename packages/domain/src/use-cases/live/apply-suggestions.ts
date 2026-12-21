import { DeadlineExceededError } from '../../errors/content/deadline-exceeded';
import type { LiveDocumentGateway, LiveTextDocument } from '../../ports/live/live-document-gateway';
import type { RevisionJournalStore } from '../../ports/live/revision-journal-store';
import type {
  ApplySuggestionsRequest,
  ApplySuggestionsResult,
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

/** Applies one change when its text is still there, and anchors what it put in so it can be undone. */
function applyOne(live: LiveTextDocument, { id, anchor, expected, replacement }: SuggestionApplication): SuggestionApplicationOutcome {
  const range = live.resolve(anchor);
  if (range === null) return { id, status: 'changed', current: null };
  const text = live.text();
  if (!expectedTextHolds(text, range, expected)) return { id, status: 'changed', current: text.slice(range.from, range.to) };
  live.replace(range, replacement);
  const applied = live.anchorFor({ from: range.from, to: range.from + replacement.length });
  return { id, status: 'applied', range: applied, replaced: expected };
}

/**
 * Applies the changes that still match, one after the other in one transaction, so that a change whose
 * text another one of the same request just replaced is found changed and left out.
 */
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
      if (late()) return null;
      // A lookup that fails must fail before the first change: what a throw leaves behind stays in the document.
      for (const { anchor } of items) live.resolve(anchor);
      return items.map((item) => applyOne(live, item));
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
 * way for what it replaced. The last change goes first, so that changes next to each other come apart
 * the way they were put together.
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
    const undone = await applyMatching(this.deps, { ...request, items: request.items.toReversed() });
    if (!undone.success) return undone;
    return { success: true, value: { ...undone.value, outcomes: undone.value.outcomes.toReversed() } };
  }
}
