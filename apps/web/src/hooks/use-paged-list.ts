'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/** One page of a cursor-paged list, as the server answers it. */
export interface ListPage<Item> {
  /** The rows of this page. */
  data: Item[];
  /** How many rows the whole list holds. */
  total: number;
  /** Where the next page starts, or null on the last page. */
  nextCursor: string | null;
}

/** The list shown, and the ways to page, reload and change it. */
export interface PagedList<Item, Page extends ListPage<Item> = ListPage<Item>> {
  /** The rows shown: the first page and every further page asked for since. */
  items: Item[];
  /** How many rows the whole list holds. */
  total: number;
  /** The page answered last, for what it says beside its rows; null before the first. */
  latestPage: Page | null;
  /** Whether a further page exists for the list shown. */
  hasMore: boolean;
  /** Whether the latest request is still running. */
  loading: boolean;
  /** Why the latest request failed, or null. */
  error: string | null;
  /** Asks for the page after the rows shown; dropped if the list changes before it answers. */
  showMore: () => void;
  /**
   * Asks for the first page again, dropping every answer still due.
   *
   * @returns Once the first page is shown, or its failure is.
   */
  reload: () => Promise<void>;
  /**
   * Changes the rows shown in place, for an answer about one of them.
   *
   * @param change - Makes the new rows from the old.
   */
  update: (change: (items: Item[]) => Item[]) => void;
}

/** The page after the rows shown, tied to the request for the list it continues. */
interface NextPage<Page> {
  /** Where it starts. */
  cursor: string;
  /**
   * Reads it, with the search and filters of the list it continues.
   *
   * @param cursor - Where the page starts, or null for the first page.
   * @returns The page.
   */
  fetchPage: (cursor: string | null) => Promise<Page>;
}

/**
 * Keeps a cursor-paged list that a search or filter changes: a new `fetchPage` reloads it from the first
 * page, and only the answer to the latest request is shown. An earlier search answering late, or a further
 * page asked for before the search changed, is dropped, so the rows on screen always belong to the search
 * shown with them.
 *
 * @param fetchPage - Reads one page; a new function (new search or filters) reloads the list.
 * @param describeError - Turns a failed request into the sentence shown.
 * @returns The list shown, with its paging state and the ways to change it.
 */
export function usePagedList<Item, Page extends ListPage<Item> = ListPage<Item>>(
  fetchPage: (cursor: string | null) => Promise<Page & ListPage<Item>>,
  describeError: (error: unknown) => string,
): PagedList<Item, Page> {
  const [items, setItems] = useState<Item[]>([]);
  const [latestPage, setLatestPage] = useState<Page | null>(null);
  const [next, setNext] = useState<NextPage<Page> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const latestRequest = useRef(0);
  // The reader of the list on screen; a further page of any other list is never asked for.
  const currentFetch = useRef(fetchPage);
  const describeReference = useRef(describeError);
  useEffect(() => {
    describeReference.current = describeError;
  }, [describeError]);

  const load = useCallback(async (read: (cursor: string | null) => Promise<Page>, cursor: string | null) => {
    const request = ++latestRequest.current;
    setLoading(true);
    setError(null);
    if (cursor === null) setNext(null);
    try {
      const page = await read(cursor);
      if (request !== latestRequest.current) return;
      setItems((current) => (cursor === null ? page.data : [...current, ...page.data]));
      setLatestPage(page);
      setNext(page.nextCursor === null ? null : { cursor: page.nextCursor, fetchPage: read });
    } catch (error_) {
      if (request === latestRequest.current) setError(describeReference.current(error_));
    } finally {
      if (request === latestRequest.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    currentFetch.current = fetchPage;
    void load(fetchPage, null);
  }, [load, fetchPage]);

  const showMore = useCallback(() => {
    if (next === null || next.fetchPage !== currentFetch.current) return;
    void load(next.fetchPage, next.cursor);
  }, [load, next]);

  const reload = useCallback(() => load(fetchPage, null), [load, fetchPage]);

  return { items, total: latestPage?.total ?? 0, latestPage, hasMore: next !== null, loading, error, showMore, reload, update: setItems };
}
