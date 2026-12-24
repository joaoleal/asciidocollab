import { KEYED_PAGE_CURSOR_MAX_LENGTH, KEYED_PAGE_CURSOR_PATTERN, keyedPage, type KeyedPage, type KeyedPageOrder } from '../../../src/use-cases/agent/keyed-page';

interface Row {
  readonly id: string;
  readonly name: string;
  readonly at: number;
}

const BY_NAME: readonly KeyedPageOrder<Row>[] = [{ of: (row) => row.name }];
const NEWEST_FIRST: readonly KeyedPageOrder<Row>[] = [{ of: (row) => row.at, descending: true }];

/**
 * Makes a row.
 *
 * @param id - Its id.
 * @param name - Its name.
 * @param at - Its time.
 * @returns The row.
 */
function row(id: string, name: string, at = 0): Row {
  return { id, name, at };
}

/**
 * Reads every page of a list, from the first.
 *
 * @param rows - The list.
 * @param order - How it is ordered.
 * @param size - Items per page.
 * @returns The ids, page by page.
 */
function allPages(rows: readonly Row[], order: readonly KeyedPageOrder<Row>[], size: number): string[][] {
  const pages: string[][] = [];
  let after: string | null = null;
  do {
    const page: KeyedPage<Row> = keyedPage(rows, order, (item) => item.id, after, size);
    pages.push(page.items.map((item) => item.id));
    after = page.next;
  } while (after !== null);
  return pages;
}

describe('keyedPage', () => {
  it('orders by the columns, settles ties by id and pages through every item once', () => {
    const rows = [row('d', 'Book'), row('a', 'Diary'), row('c', 'Articles'), row('b', 'Book')];
    expect(allPages(rows, BY_NAME, 2)).toEqual([
      ['c', 'b'],
      ['d', 'a'],
    ]);
  });

  it('puts larger values first in a descending column', () => {
    const rows = [row('a', '', 1), row('b', '', 3), row('c', '', 2)];
    expect(allPages(rows, NEWEST_FIRST, 1)).toEqual([['b'], ['c'], ['a']]);
  });

  it('starts after the cursor’s key when its item has left the list', () => {
    const rows = [row('a', 'Articles'), row('b', 'Book'), row('c', 'Diary')];
    const first = keyedPage(rows, BY_NAME, (item) => item.id, null, 2);
    const rest = keyedPage(
      rows.filter((item) => item.id !== 'b'),
      BY_NAME,
      (item) => item.id,
      first.next,
      2,
    );
    expect(rest.items.map((item) => item.id)).toEqual(['c']);
    expect(rest.next).toBeNull();
  });

  it('neither skips nor repeats an item that moved past the cursor', () => {
    const rows = [row('a', 'Articles'), row('b', 'Book'), row('c', 'Diary')];
    const first = keyedPage(rows, BY_NAME, (item) => item.id, null, 1);
    const moved = [row('a', 'Zines'), row('b', 'Book'), row('c', 'Diary')];
    const rest = keyedPage(moved, BY_NAME, (item) => item.id, first.next, 5);
    expect(rest.items.map((item) => item.id)).toEqual(['b', 'c', 'a']);
  });

  it('answers an empty page once the cursor is past every item', () => {
    const rows = [row('a', 'Articles'), row('b', 'Book')];
    const first = keyedPage(rows, BY_NAME, (item) => item.id, null, 1);
    const rest = keyedPage([row('a', 'Articles')], BY_NAME, (item) => item.id, first.next, 1);
    expect(rest).toEqual({ items: [], next: null });
  });

  it('starts over on a cursor that is not one of the list’s', () => {
    const rows = [row('a', 'Articles'), row('b', 'Book')];
    const otherList = keyedPage(rows, [...BY_NAME, ...NEWEST_FIRST], (item) => item.id, null, 1).next;
    for (const cursor of ['not-a-cursor', Buffer.from('{"a":1}').toString('base64url'), Buffer.from('[1,2]').toString('base64url'), otherList ?? '']) {
      expect(keyedPage(rows, BY_NAME, (item) => item.id, cursor, 1).items.map((item) => item.id)).toEqual(['a']);
    }
  });

  it('hands out cursors a query string carries as they are, within the advertised length', () => {
    const name = `"\\${'é'.repeat(98)}`;
    const rows = [row('550e8400-e29b-41d4-a716-446655440001', name), row('550e8400-e29b-41d4-a716-446655440002', name)];
    const { next } = keyedPage(rows, BY_NAME, (item) => item.id, null, 1);
    expect(next).toMatch(new RegExp(KEYED_PAGE_CURSOR_PATTERN));
    expect(next?.length).toBeLessThanOrEqual(KEYED_PAGE_CURSOR_MAX_LENGTH);
  });
});
