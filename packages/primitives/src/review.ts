import { isOneOf } from './agent/membership';

/**
 * The kinds a review item may take: a discussion comment, a trackable task, or a suggested change a
 * person accepts or rejects.
 *
 * Defined here because the domain enforces these sets and the browser-safe wire contracts carry them,
 * and neither may import the other.
 */
export const REVIEW_ITEM_KINDS = ['comment', 'task', 'suggestion'] as const;
/** Whether a review item is a comment, a task or a suggestion (lowercase, as transported). */
export type ReviewItemKind = (typeof REVIEW_ITEM_KINDS)[number];

/** The statuses a task may take, in lifecycle order. */
export const REVIEW_ITEM_STATUSES = ['open', 'in_progress', 'resolved', 'wontfix'] as const;
/** Lifecycle status of a task-kind item (null for comments and suggestions). */
export type ReviewItemStatus = (typeof REVIEW_ITEM_STATUSES)[number];

/**
 * The anchor states an item may take, best first:
 * - `located`: the relative-position anchor resolves to an exact passage.
 * - `section`: the passage is gone; the item is pinned to its enclosing section.
 * - `detached`: neither passage nor section resolves; the item lives in the tray.
 */
export const ANCHOR_STATES = ['located', 'section', 'detached'] as const;
/** How well a root item's anchor currently resolves against the live document. */
export type AnchorState = (typeof ANCHOR_STATES)[number];

/**
 * Narrows any value to a review item kind.
 *
 * @param value - The candidate kind, typically from a query string, a request body or a stored row.
 * @returns True when `value` is exactly one of the published kinds.
 */
export function isReviewItemKind(value: unknown): value is ReviewItemKind {
  return isOneOf(REVIEW_ITEM_KINDS, value);
}

/**
 * Narrows any value to a task status.
 *
 * @param value - The candidate status, typically from a query string, a request body or a stored row.
 * @returns True when `value` is exactly one of the published statuses.
 */
export function isReviewItemStatus(value: unknown): value is ReviewItemStatus {
  return isOneOf(REVIEW_ITEM_STATUSES, value);
}

/**
 * Narrows any value to an anchor state.
 *
 * @param value - The candidate state, typically from a stored row.
 * @returns True when `value` is exactly one of the published anchor states.
 */
export function isAnchorState(value: unknown): value is AnchorState {
  return isOneOf(ANCHOR_STATES, value);
}
