import { AUDIT_AGENT_SUGGESTION_OUTDATED } from '../../audit-actions';
import type { ReviewComment } from '../../entities/review-comment';
import type { ReviewCommentRepository } from '../../ports/review/review-comment.repository';
import type { Clock } from '../../ports/time/clock';
import { auditSuggestions, type SuggestionAuditDependencies } from '../review/suggestion-decisions';
import { announceSuggestions } from '../review/suggestion-events';

/** Milliseconds in a day. */
const DAY_MS = 86_400_000;

/** How long an open suggestion waits before it counts as outdated, in days. */
export const SUGGESTION_UNTOUCHED_DAYS = 30;

/**
 * How long past its deadline an accept may still be settling, in milliseconds: the answer's own way
 * back and the writes that follow it.
 */
export const ACCEPT_SETTLE_GRACE_MS = 60_000;

/** The stores a suggestion sweep touches. */
export interface SweepSuggestionsDependencies extends SuggestionAuditDependencies {
  /** The suggestions, and comments left behind by deleted files. */
  readonly reviews: Pick<ReviewCommentRepository, 'expireBefore' | 'deleteWithoutDocument'>;
  /** The time of the sweep. */
  readonly clock: Clock;
  /** How long the live side may take to answer an accept, in milliseconds. */
  readonly collabDeadlineMs: number;
}

/** What one sweep changed. */
export interface SuggestionSweep {
  /** Suggestions that became outdated: an accept died with its process, or nobody touched them for long. */
  readonly outdated: number;
  /** Comments and tasks removed because their file is gone. */
  readonly removedComments: number;
}

/**
 * Marks suggestions as outdated whose accept never finished, or that nobody touched for thirty days,
 * and removes comments and tasks whose file was deleted. An outdated suggestion itself stays until it
 * is replaced, withdrawn or rejected.
 */
export class SweepSuggestionsUseCase {
  /**
   * @param dependencies - The stores a sweep touches.
   */
  constructor(private readonly dependencies: SweepSuggestionsDependencies) {}

  /**
   * Runs one sweep.
   *
   * @returns How much it changed.
   * @throws {Error} Only on a storage failure.
   */
  async execute(): Promise<SuggestionSweep> {
    const { reviews, clock, collabDeadlineMs, events } = this.dependencies;
    const now = clock.now();
    const outdated = await reviews.expireBefore({
      acceptingSince: new Date(now.getTime() - collabDeadlineMs - ACCEPT_SETTLE_GRACE_MS),
      untouchedSince: new Date(now.getTime() - SUGGESTION_UNTOUCHED_DAYS * DAY_MS),
      now,
    });
    const byProject = new Map<string, ReviewComment[]>();
    for (const item of outdated) byProject.set(item.projectId.value, [...(byProject.get(item.projectId.value) ?? []), item]);
    for (const items of byProject.values()) {
      const [{ projectId }] = items;
      await auditSuggestions(this.dependencies, { actorId: null, projectId, action: AUDIT_AGENT_SUGGESTION_OUTDATED, metadata: { reason: 'age' } }, items);
      announceSuggestions(events, projectId, items);
    }
    return { outdated: outdated.length, removedComments: await reviews.deleteWithoutDocument() };
  }
}
