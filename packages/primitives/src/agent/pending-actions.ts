import { isOneOf } from './membership';

/** What an agent asked for that a person must approve before it happens. */
export const PENDING_ACTION_KINDS = ['DELETE', 'MOVE', 'OVERSIZE_EDIT', 'BINARY_REPLACE', 'PUSH', 'DIRECT_WRITE'] as const;
/** A pending action's kind, as stored. */
export type PendingActionKind = (typeof PENDING_ACTION_KINDS)[number];

/**
 * A pending action's lifecycle: pending, then approved and applied or failed; or rejected, expired or
 * cancelled without running.
 */
export const PENDING_ACTION_STATES = [
  'PENDING',
  'APPROVED',
  'APPLIED',
  'REJECTED',
  'EXPIRED',
  'CANCELLED',
  'FAILED',
] as const;
/** A pending action's state, as stored. */
export type PendingActionState = (typeof PENDING_ACTION_STATES)[number];

/**
 * Narrows any value to a pending action kind.
 *
 * @param value - The candidate kind string.
 * @returns True when `value` is exactly one of the published kinds.
 */
export function isPendingActionKind(value: unknown): value is PendingActionKind {
  return isOneOf(PENDING_ACTION_KINDS, value);
}

/**
 * Narrows any value to a pending action state.
 *
 * @param value - The candidate state string.
 * @returns True when `value` is exactly one of the published states.
 */
export function isPendingActionState(value: unknown): value is PendingActionState {
  return isOneOf(PENDING_ACTION_STATES, value);
}
