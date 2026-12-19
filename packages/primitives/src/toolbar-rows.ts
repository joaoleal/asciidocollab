/**
 * The number of rows the editor's toolbar ribbon occupies, as stored and transported.
 *
 * Defined here rather than in `domain`, `shared` or `apps/web` because all four consumers must
 * agree on it and none of them can reach the others: `domain` may depend only inward, `shared`
 * must stay browser-safe, and `apps/web` depends on neither.
 */
export type ToolbarRowsValue = 1 | 2;

/** Every recognised toolbar row count, in the order the row-layout control offers them. */
export const TOOLBAR_ROWS_VALUES: readonly ToolbarRowsValue[] = [1, 2];

/**
 * Narrows any value to a recognised toolbar row count.
 *
 * @param value - The candidate, typically read from storage, a response or a request body.
 * @returns True when `value` is exactly one of the supported row counts (no fractions, no strings).
 */
export function isToolbarRowsValue(value: unknown): value is ToolbarRowsValue {
  const counts: readonly unknown[] = TOOLBAR_ROWS_VALUES;
  return counts.includes(value);
}
