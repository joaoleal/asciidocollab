'use client';

/**
 * Keeps the git read models (working-tree status, per-file badges) current while people edit. Those
 * models are otherwise re-read only after a git action, so typing left the toolbar on "Up to date",
 * the tree without a change marker and "Discard changes" hidden until a page reload.
 *
 * Four triggers, all bounded so the status endpoints are never polled in a tight loop:
 *
 * - **Content changes** from the project's SSE stream — a collaborator's (or the
 *   viewer's own) live edit, or a save. The refresh waits until the
 *   edits have settled ({@link GIT_REFRESH_SETTLE_MS} after the last change, which is longer than the
 *   collaboration server's write-back debounce, so the edit is on disk by the time git looks), but
 *   never longer than {@link GIT_REFRESH_MAX_WAIT_MS} from the first change of a burst, so someone
 *   typing without pause still sees the status move.
 * - **File-tree changes** (create, rename, move, delete): already on disk when announced, so the wait is
 *   only long enough to take a run of them as one ({@link GIT_REFRESH_TREE_SETTLE_MS}).
 * - **A finished git operation or a commit**, whoever made it: refreshed at once, since its result is already on
 *   disk and the branch, status and badges on screen are stale until then.
 * - **Returning to the tab** (window focus / the page becoming visible), coalesced into one refresh
 *   and throttled to {@link GIT_REFRESH_MIN_FOCUS_INTERVAL_MS} so alt-tabbing doesn't hammer the API.
 *
 * Nothing refreshes while the tab is hidden — a change that settles then is refreshed on return —
 * and nothing at all happens for a project that is not connected to git.
 *
 * From the first change until the refresh it causes has been read, the hook reports the models as
 * being refreshed, so the screen can say so instead of showing a stale answer as if it were final.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useFileTreeEvents } from '@/hooks/use-file-tree-events';

/** Quiet period after the last content/file-tree change before the git status is re-read. */
export const GIT_REFRESH_SETTLE_MS = 3000;
/** Quiet period after the last file-tree change, which needs no write-back to wait for. */
export const GIT_REFRESH_TREE_SETTLE_MS = 300;
/** Longest a burst of continuous changes may postpone a refresh. */
export const GIT_REFRESH_MAX_WAIT_MS = 15_000;
/** Delay that coalesces the focus + visibilitychange pair a tab switch fires into one refresh. */
export const GIT_REFRESH_FOCUS_DELAY_MS = 300;
/** Minimum spacing between refreshes triggered by returning to the tab. */
export const GIT_REFRESH_MIN_FOCUS_INTERVAL_MS = 5000;

/** Options for {@link useGitAutoRefresh}. */
export interface UseGitAutoRefreshOptions {
  /** The project whose event stream drives the refresh. */
  projectId: string;
  /** Whether the project is connected to git; when false the hook never refreshes. */
  enabled: boolean;
  /** Re-reads the git read models, settling once they are read. The latest callback is always the one invoked. */
  onRefresh: () => unknown;
}

/**
 * React hook that re-reads the git read models after content changes and on returning to the tab.
 *
 * @param options - The project, whether it is git-connected, and the refresh callback.
 * @returns Whether the read models are behind a change and being brought up to date.
 */
export function useGitAutoRefresh({ projectId, enabled, onRefresh }: UseGitAutoRefreshOptions): boolean {
  const [refreshing, setRefreshing] = useState(false);
  // The latest change or refresh: only the refresh that answers it may say the models are up to date.
  const generation = useRef(0);
  const onRefreshReference = useRef(onRefresh);
  const enabledReference = useRef(enabled);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const focusTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // When the current burst of changes began, so a steady stream can't postpone the refresh forever.
  const burstStartedAt = useRef<number | null>(null);
  // When the last live edit can be expected on disk.
  const contentSettlesAt = useRef(Number.NEGATIVE_INFINITY);
  const lastRefreshAt = useRef(Number.NEGATIVE_INFINITY);
  // A refresh came due while the tab was hidden; the next return to the tab must run it unthrottled.
  const pendingWhileHidden = useRef(false);

  useEffect(() => {
    onRefreshReference.current = onRefresh;
  }, [onRefresh]);

  const clearTimers = useCallback(() => {
    if (settleTimer.current !== null) clearTimeout(settleTimer.current);
    if (focusTimer.current !== null) clearTimeout(focusTimer.current);
    settleTimer.current = null;
    focusTimer.current = null;
    burstStartedAt.current = null;
  }, []);

  const runRefresh = useCallback(() => {
    clearTimers();
    if (!enabledReference.current) return;
    if (document.visibilityState === 'hidden') {
      pendingWhileHidden.current = true;
      return;
    }
    generation.current += 1;
    const current = generation.current;
    setRefreshing(true);
    pendingWhileHidden.current = false;
    lastRefreshAt.current = Date.now();
    const settled = () => {
      if (generation.current === current) setRefreshing(false);
    };
    Promise.resolve(onRefreshReference.current()).then(settled, settled);
  }, [clearTimers]);

  const scheduleAfter = useCallback((settleMs: number) => {
    if (!enabledReference.current) return;
    generation.current += 1;
    setRefreshing(true);
    const now = Date.now();
    burstStartedAt.current ??= now;
    const untilMaxWait = burstStartedAt.current + GIT_REFRESH_MAX_WAIT_MS - now;
    if (settleTimer.current !== null) clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(runRefresh, Math.max(0, Math.min(settleMs, untilMaxWait)));
  }, [runRefresh]);

  /** Never sooner than an edit still waiting to be written would have been read. */
  const scheduleAfterTreeChange = () => scheduleAfter(Math.max(GIT_REFRESH_TREE_SETTLE_MS, contentSettlesAt.current - Date.now()));

  useFileTreeEvents(projectId, {
    onContentChanged: () => {
      contentSettlesAt.current = Date.now() + GIT_REFRESH_SETTLE_MS;
      scheduleAfter(GIT_REFRESH_SETTLE_MS);
    },
    onFileTreeEvent: scheduleAfterTreeChange,
    onAgentFileChanged: scheduleAfterTreeChange,
    onTreeChanged: runRefresh,
    onGitStateChanged: runRefresh,
  });

  useEffect(() => {
    enabledReference.current = enabled;
    if (!enabled) {
      clearTimers();
      setRefreshing(false);
      return;
    }

    const scheduleOnReturn = () => {
      if (document.visibilityState === 'hidden' || focusTimer.current !== null) return;
      focusTimer.current = setTimeout(() => {
        focusTimer.current = null;
        const throttled = Date.now() - lastRefreshAt.current < GIT_REFRESH_MIN_FOCUS_INTERVAL_MS;
        if (throttled && !pendingWhileHidden.current) return;
        runRefresh();
      }, GIT_REFRESH_FOCUS_DELAY_MS);
    };

    window.addEventListener('focus', scheduleOnReturn);
    document.addEventListener('visibilitychange', scheduleOnReturn);
    return () => {
      window.removeEventListener('focus', scheduleOnReturn);
      document.removeEventListener('visibilitychange', scheduleOnReturn);
      clearTimers();
    };
  }, [enabled, clearTimers, runRefresh]);

  return refreshing;
}
