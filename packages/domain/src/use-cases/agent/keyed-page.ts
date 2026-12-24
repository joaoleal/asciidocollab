/** Longest cursor a keyed page hands out: room for a 100-character name with its id, escaped and encoded. */
export const KEYED_PAGE_CURSOR_MAX_LENGTH = 1024;

/** What a keyed page's cursor looks like: base64url, so a query string carries it unescaped. */
export const KEYED_PAGE_CURSOR_PATTERN = '^[A-Za-z0-9_-]+$';

/** A value a list is ordered by: text, compared as people read it, or a number. */
type SortValue = string | number;

/** One column a keyed list is ordered by, before the id that settles every tie. */
export interface KeyedPageOrder<T> {
  /**
   * Reads the column's value from an item.
   *
   * @param item - One item of the list.
   * @returns The value it is ordered by.
   */
  readonly of: (item: T) => SortValue;
  /** Whether larger values come first. */
  readonly descending?: boolean;
}

/** One page of a keyed list. */
export interface KeyedPage<T> {
  /** The items on the page, in the list's order. */
  readonly items: T[];
  /** The cursor the next page starts after, or null on the last page. */
  readonly next: string | null;
}

/** Compares two column values: numbers by size, text as people read it, a mix by its text. */
function compareValues(a: SortValue, b: SortValue): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b));
}

/** Compares two keys, column by column, then by id in code-point order. */
function compareKeys<T>(order: readonly KeyedPageOrder<T>[], a: readonly SortValue[], b: readonly SortValue[]): number {
  for (const [index, column] of order.entries()) {
    const compared = compareValues(a[index], b[index]);
    if (compared !== 0) return column.descending === true ? -compared : compared;
  }
  const idA = String(a[order.length]);
  const idB = String(b[order.length]);
  if (idA === idB) return 0;
  return idA < idB ? -1 : 1;
}

/** Reads a cursor back into the key it was made from, or null when it is not one of this list's. */
function keyOfCursor(cursor: string, columns: number): SortValue[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length !== columns + 1) return null;
  const key: SortValue[] = [];
  for (const value of parsed) {
    if (typeof value !== 'string' && typeof value !== 'number') return null;
    key.push(value);
  }
  return typeof key[columns] === 'string' ? key : null;
}

/**
 * Orders a list and returns the page after a cursor. The cursor carries the sort key of the last item
 * shown, not its position, so the next page starts after the first item that sorts past it: an item
 * that left the list, or moved, since the previous page never makes it start over or skip.
 *
 * @param items - The whole list, in any order.
 * @param order - The columns it is ordered by; the id settles every tie.
 * @param idOf - Reads an item's id.
 * @param after - The previous page's cursor, or null for the first page. A cursor that is not one of
 *   this list's starts the list over.
 * @param size - Items per page, at least one.
 * @returns The page and the cursor of the next one.
 */
export function keyedPage<T>(
  items: readonly T[],
  order: readonly KeyedPageOrder<T>[],
  idOf: (item: T) => string,
  after: string | null,
  size: number,
): KeyedPage<T> {
  const keyOf = (item: T): SortValue[] => [...order.map((column) => column.of(item)), idOf(item)];
  const sorted = items.toSorted((a, b) => compareKeys(order, keyOf(a), keyOf(b)));
  const cursorKey = after === null ? null : keyOfCursor(after, order.length);
  const past = cursorKey === null ? 0 : sorted.findIndex((item) => compareKeys(order, keyOf(item), cursorKey) > 0);
  const start = past === -1 ? sorted.length : past;
  const page = sorted.slice(start, start + size);
  const last = page.at(-1);
  const next = last !== undefined && start + size < sorted.length ? Buffer.from(JSON.stringify(keyOf(last)), 'utf8').toString('base64url') : null;
  return { items: page, next };
}
