import { isOneOf } from './membership';

/** The change a suggestion proposes: three text operations, a new text file, and two binary ones. */
export const SUGGESTION_OPERATIONS = ['REPLACE', 'INSERT', 'DELETE', 'CREATE_FILE', 'ADD_BINARY', 'REPLACE_BINARY'] as const;
/** A suggestion's operation, as stored. */
export type SuggestionOperation = (typeof SUGGESTION_OPERATIONS)[number];

/**
 * Where an undecided suggestion stands; a decided one is deleted. `ACCEPTING` holds only while the live
 * document applies an accept.
 */
export const SUGGESTION_OUTCOMES = ['OPEN', 'ACCEPTING', 'OUTDATED'] as const;
/** A suggestion's outcome, as stored. */
export type SuggestionOutcome = (typeof SUGGESTION_OUTCOMES)[number];

/**
 * Narrows any value to a suggestion operation.
 *
 * @param value - The candidate operation string.
 * @returns True when `value` is exactly one of the published operations.
 */
export function isSuggestionOperation(value: unknown): value is SuggestionOperation {
  return isOneOf(SUGGESTION_OPERATIONS, value);
}

/**
 * Narrows any value to a suggestion outcome.
 *
 * @param value - The candidate outcome string.
 * @returns True when `value` is exactly one of the published outcomes.
 */
export function isSuggestionOutcome(value: unknown): value is SuggestionOutcome {
  return isOneOf(SUGGESTION_OUTCOMES, value);
}
