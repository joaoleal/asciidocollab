'use client';

/**
 * Loads the project's connected repository's commit history for the history panel, one page at a
 * time. This is a read-only display: a project with no connected git repository must resolve to an
 * empty, not-connected result, with no error surfaced.
 *
 * Only the first page is fetched up front; the panel asks for each further page with `loadMore` as
 * the user scrolls toward the end, following the server's opaque `nextCursor`. A repository with a
 * hundred thousand commits therefore costs one small request to open, not one huge one.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { getHistory } from '@/lib/api/git';
import { ApiError } from '@/lib/api/transport';
import type { CommitDto } from '@asciidocollab/shared';

/** ApiError status codes that mean "this project has no connected git repository" — not a failure. */
const NOT_CONNECTED_STATUSES: ReadonlySet<number> = new Set([404]);

/** Options narrowing the loaded history and choosing its page size. */
export interface UseGitHistoryOptions {
  /** Project-relative path to scope the history to a single file's commits. */
  path?: string;
  /** Commits per page. Omitted to use the server's default; the server caps it. */
  limit?: number;
  /** Keeps only commits whose message contains this text. Blank means no filter. */
  message?: string;
  /** Keeps only commits whose author name or email contains this text. Blank means no filter. */
  author?: string;
  /**
   * Whether to actually fetch. Defaults to `true`. A caller that only shows history inside a
   * closed panel/dialog can pass `false` (for example, the panel's own `open` prop) so mounting
   * it never fires a request until it is actually shown.
   */
  enabled?: boolean;
}

/** The project's commit history loaded so far, and the state of its first and later pages. */
export interface UseGitHistory {
  /** Every commit loaded so far, most recent first. Empty when not yet loaded or not connected. */
  commits: CommitDto[];
  /** True once the history has loaded and the project has a connected git repository. */
  connected: boolean;
  /** True while the FIRST page is loading. */
  loading: boolean;
  /**
   * A genuinely unexpected failure of the first page. A project with no connected git repository
   * (404) is NOT an error — it simply resolves to `connected:false` and empty `commits` — so this
   * stays null in that case.
   */
  error: string | null;
  /** True when the server reported a further page that has not been loaded yet. */
  hasMore: boolean;
  /** True while a further page is loading. */
  loadingMore: boolean;
  /** Why the most recent further page failed to load, or null. Cleared by the next attempt. */
  loadMoreError: string | null;
  /**
   * Loads the next page and appends it. Does nothing while the first page or another page is still
   * loading, or when there is no further page — so a scroll handler may call it freely.
   */
  loadMore: () => Promise<void>;
  /** Reloads from the first page — for use after a commit/discard/amend changes the history. */
  refetch: () => Promise<void>;
}

/**
 * Narrows a blank filter to "no filter", so typing spaces never starts a new request.
 *
 * @param text - The filter as typed, or undefined.
 * @returns The trimmed text, or undefined when blank.
 */
function filterOrUndefined(text: string | undefined): string | undefined {
  return text?.trim() || undefined;
}

/**
 * React hook returning the project's connected repository's commit history for the history panel,
 * paged on demand.
 *
 * @param projectId - The project whose history to load.
 * @param options - Scoping, filtering, page size and whether to fetch at all.
 * @returns The commits loaded so far, the load state, and the `loadMore`/`refetch` actions.
 */
export function useGitHistory(projectId: string, options?: UseGitHistoryOptions): UseGitHistory {
  const [commits, setCommits] = useState<CommitDto[]>([]);
  const [connected, setConnected] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);

  const path = options?.path;
  const limit = options?.limit;
  const message = filterOrUndefined(options?.message);
  const author = filterOrUndefined(options?.author);
  const enabled = options?.enabled ?? true;

  // Every first-page load starts a new generation; a page that resolves for an older generation
  // (a superseded filter, a refetch, an unmount) is dropped rather than appended to the wrong list.
  const generation = useRef(0);
  // Mirrors of the state `loadMore` reads, so the guard sees the latest values synchronously even
  // when two scroll events call it within the same render.
  const cursorReference = useRef<string | null>(null);
  const busyReference = useRef(true);

  const load = useCallback(
    async (active: () => boolean) => {
      const seq = ++generation.current;
      const isCurrent = () => active() && seq === generation.current;
      cursorReference.current = null;
      setNextCursor(null);
      setLoadingMore(false);
      setLoadMoreError(null);
      if (!enabled) {
        busyReference.current = false;
        if (isCurrent()) setLoading(false);
        return;
      }
      busyReference.current = true;
      setLoading(true);
      setError(null);
      try {
        const page = await getHistory(projectId, { path, limit, message, author });
        if (isCurrent()) {
          const cursor = page.nextCursor ?? null;
          setCommits(page.commits);
          setConnected(true);
          cursorReference.current = cursor;
          setNextCursor(cursor);
        }
      } catch (error_) {
        if (!isCurrent()) return;
        setCommits([]);
        setConnected(false);
        if (error_ instanceof ApiError && NOT_CONNECTED_STATUSES.has(error_.status)) {
          // No connected git repository: not connected, not an error — the panel simply shows nothing.
        } else {
          setError('Failed to load git history.');
        }
      } finally {
        if (isCurrent()) {
          busyReference.current = false;
          setLoading(false);
        }
      }
    },
    [projectId, path, limit, message, author, enabled],
  );

  useEffect(() => {
    let active = true;
    void load(() => active);
    return () => {
      active = false;
      // An unmount or option change invalidates any page still in flight for this generation.
      generation.current += 1;
    };
  }, [load]);

  const loadMore = useCallback(async () => {
    const cursor = cursorReference.current;
    if (busyReference.current || cursor === null) return;
    const seq = generation.current;
    busyReference.current = true;
    setLoadingMore(true);
    setLoadMoreError(null);
    try {
      const page = await getHistory(projectId, { path, limit, message, author, cursor });
      if (seq !== generation.current) return;
      const next = page.nextCursor ?? null;
      setCommits((previous) => [...previous, ...page.commits]);
      cursorReference.current = next;
      setNextCursor(next);
    } catch {
      if (seq !== generation.current) return;
      setLoadMoreError('Failed to load more commits.');
    } finally {
      if (seq === generation.current) {
        busyReference.current = false;
        setLoadingMore(false);
      }
    }
  }, [projectId, path, limit, message, author]);

  const refetch = useCallback(() => load(() => true), [load]);

  return {
    commits,
    connected,
    loading,
    error,
    hasMore: nextCursor !== null,
    loadingMore,
    loadMoreError,
    loadMore,
    refetch,
  };
}
