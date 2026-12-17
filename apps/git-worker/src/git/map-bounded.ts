/** How many files are opened, or git processes started, at once. */
const CONCURRENCY = 32;

/**
 * Runs `work` over a list without starting all of it at the same moment, which for a large project
 * would run out of file handles.
 *
 * @param items - What to work on.
 * @param work - Handles one item.
 * @returns What `work` returned for each, in the order of `items`.
 * @throws {Error} Whatever `work` throws first.
 */
export async function mapBounded<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let start = 0; start < items.length; start += CONCURRENCY) {
    results.push(...(await Promise.all(items.slice(start, start + CONCURRENCY).map((item) => work(item)))));
  }
  return results;
}
