'use client';

/**
 * Keeps the git read models (working-tree status, per-file badges) current while people edit. Those
 * models are otherwise re-read only after a git action, so typing left the toolbar on "Up to date",
 * the tree without a change marker and "Discard changes" hidden until a page reload.
 *
 * Three triggers, both bounded so the status endpoints are never polled in a tight loop:
 *
 * - **Content and file-tree changes** from the project's SSE stream — a collaborator's (or the
 *   viewer's own) live edit, a save, or a create/rename/move/delete. The refresh waits until the
 *   edits have settled ({@link GIT_REFRESH_SETTLE_MS} after the last change, which is longer than the
 *   collaboration server's write-back debounce, so the edit is on disk by the time git looks), but
 *   never longer than {@link GIT_REFRESH_MAX_WAIT_MS} from the first change of a burst, so someone
 *   typing without pause still sees the status move.
 * - **A finished git operation or a commit**, whoever made it: refreshed at once, since its result is already on
 *   disk and the branch, status and badges on screen are stale until then.
 * - **Returning to the tab** (window focus / the page becoming visible), coalesced into one refresh
 *   and throttled to {@link GIT_REFRESH_MIN_FOCUS_INTERVAL_MS} so alt-tabbing doesn't hammer the API.
 *
 * Nothing refreshes while the tab is hidden — a change that settles then is refreshed on return —
 * and nothing at all happens for a project that is not connected to git.
 */
import { useCallback, useEffect, useRef } from 'react';
import { useFileTreeEvents } from '@/hooks/use-file-tree-events';

/** Quiet period after the last content/file-tree change before the git status is re-read. */
export const GIT_REFRESH_SETTLE_MS = 3000;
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
  /** Re-reads the git read models. The latest callback is always the one invoked. */
  onRefresh: () => void;
}

/**
 * React hook that re-reads the git read models after content changes and on returning to the tab.
 *
 * @param options - The project, whether it is git-connected, and the refresh callback.
 */
export function useGitAutoRefresh({ projectId, enabled, onRefresh }: UseGitAutoRefreshOptions): void {
  const onRefreshReference = useRef(onRefresh);
  const enabledReference = useRef(enabled);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const focusTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // When the current burst of changes began, so a steady stream can't postpone the refresh forever.
  const burstStartedAt = useRef<number | null>(null);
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
    pendingWhileHidden.current = false;
    lastRefreshAt.current = Date.now();
    onRefreshReference.current();
  }, [clearTimers]);

  const scheduleAfterChange = useCallback(() => {
    if (!enabledReference.current) return;
    const now = Date.now();
    burstStartedAt.current ??= now;
    const untilMaxWait = burstStartedAt.current + GIT_REFRESH_MAX_WAIT_MS - now;
    if (settleTimer.current !== null) clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(runRefresh, Math.max(0, Math.min(GIT_REFRESH_SETTLE_MS, untilMaxWait)));
  }, [runRefresh]);

  useFileTreeEvents(projectId, {
    onContentChanged: scheduleAfterChange,
    onFileTreeEvent: scheduleAfterChange,
    onTreeChanged: runRefresh,
    onGitStateChanged: runRefresh,
  });

  useEffect(() => {
    enabledReference.current = enabled;
    if (!enabled) {
      clearTimers();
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
}
