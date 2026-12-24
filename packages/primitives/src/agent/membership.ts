/**
 * Tests whether an unknown value is one of a closed set of string literals.
 *
 * Shared by every guard in this folder, so each set's guard is the same membership test and none of
 * them needs a type assertion.
 *
 * @param values - The closed set to test against.
 * @param value - The candidate, typically read from storage, a request body or a response.
 * @returns True when `value` is a string equal to one of `values`.
 */
export function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  const members: readonly unknown[] = values;
  return typeof value === 'string' && members.includes(value);
}
