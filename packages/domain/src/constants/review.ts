/** @file Review constants for the domain layer; the closed value sets come from `@asciidocollab/primitives`. */
import type { ReviewItemKind, ReviewItemStatus } from '@asciidocollab/primitives';

export {
  REVIEW_ITEM_KINDS,
  REVIEW_ITEM_STATUSES,
  ANCHOR_STATES,
  isReviewItemKind,
  isReviewItemStatus,
  isAnchorState,
} from '@asciidocollab/primitives';
export type { ReviewItemKind, ReviewItemStatus, AnchorState } from '@asciidocollab/primitives';

/**
 * Maximum length, in characters, of a review comment/reply body. The single
 * authority for body length across every layer: the domain use cases enforce it,
 * and `@asciidocollab/shared` re-exports this exact constant for the API boundary.
 */
export const REVIEW_BODY_MAX_LEN = 4000;

/** The kinds a person creates and converts between directly; a suggestion is proposed, never converted. */
export type DiscussionItemKind = Exclude<ReviewItemKind, 'suggestion'>;

/**
 * Narrows any value to a kind a person may create or convert to directly.
 *
 * @param value - The candidate kind, typically from a request body.
 * @returns True for `comment` and `task`; false for `suggestion` and anything else.
 */
export function isDiscussionItemKind(value: unknown): value is DiscussionItemKind {
  return value === 'comment' || value === 'task';
}

/** The task statuses that represent a resolved/closed task (stamp resolvedAt/By). */
export const RESOLVED_TASK_STATUSES: readonly ReviewItemStatus[] = ['resolved', 'wontfix'];

/**
 * Tells whether a task status carries a resolution stamp.
 *
 * @param status - The task status to classify.
 * @returns True for `resolved` and `wontfix`.
 */
export function isResolvedStatus(status: ReviewItemStatus): boolean {
  return RESOLVED_TASK_STATUSES.includes(status);
}
