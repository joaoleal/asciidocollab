'use client';

/**
 * Polls whether the project currently has ANY whole-project git operation in flight — the
 * collaboration-facing "git activity" signal a member sees regardless of who triggered the
 * operation (another member, or the system). Derived entirely from the same `GitOperation` row the
 * progress-polling status read uses; this hook just reads it on an interval instead of once.
 *
 * Follows the same not-connected convention as {@link useGitStatus}: a project with no connected
 * git repository (404) resolves to `activeOperation: null`, not an error.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { getActiveGitOperation, getGitOperation } from '@/lib/api/git';
import { ApiError } from '@/lib/api/transport';
import { startVisibleInterval } from '@/lib/visible-interval';
import type { GitOperationStatusDto } from '@asciidocollab/shared';

/** How often the project's active operation is re-read while this hook is mounted. */
const POLL_INTERVAL_MS = 4000;

/**
 * How long a success stays in `finishedOperation`, in ms: long enough for the indicator to show its
 * check mark and fade it out, then it is forgotten, so an indicator mounted later does not repeat it.
 */
export const FINISHED_HELD_MS = 2000;

/** ApiError status codes that mean "this project has no connected git repository" — not a failure. */
const NOT_CONNECTED_STATUSES: ReadonlySet<number> = new Set([404]);

/** The project's currently active git operation, for the presence-style activity indicator. */
export interface UseGitActivity {
  /** The project's current active operation, or null when none is active (or not yet loaded). */
  activeOperation: GitOperationStatusDto | null;
  /**
   * A genuinely unexpected load failure. A project with no connected git repository (404) is NOT
   * an error — it simply resolves to `activeOperation: null` — so this stays null in that case.
   */
  error: string | null;
  /**
   * The last operation seen running that then ended in success, so the indicator can say so for a
   * moment. Null until one does, and again {@link FINISHED_HELD_MS} later; a failed or aborted
   * operation never lands here.
   */
  finishedOperation: GitOperationStatusDto | null;
}

/**
 * React hook polling the project's current whole-project git operation for the activity indicator.
 *
 * @param projectId - The project whose active operation to poll.
 * @param enabled - Whether the project is git-connected. Defaults to `true`. When `false`, the hook
 *   does no polling at all (and resolves to `activeOperation: null`): a project with no connected
 *   repository would otherwise 404 on every poll forever. Callers pass their git-connected state
 *   here; when a project becomes connected later, flipping this to `true` starts the polling.
 */
export function useGitActivity(projectId: string, enabled: boolean = true): UseGitActivity {
  const [activeOperation, setActiveOperation] = useState<GitOperationStatusDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [finishedOperation, setFinishedOperation] = useState<GitOperationStatusDto | null>(null);
  // The operation the last poll saw running, so its disappearance can be looked up.
  const lastActive = useRef<GitOperationStatusDto | null>(null);
  // Monotonic id of the most recently STARTED load. Two overlapping polls can have their responses
  // reordered by the network; a slower older request that resolves after a newer one has already
  // started must not be allowed to overwrite the newer result.
  const requestSeq = useRef(0);

  // How an operation that stopped being active ended. Only a success is shown; any failure to find
  // out shows nothing, since the indicator would otherwise claim an outcome it does not know.
  const announceIfSucceeded = useCallback(async (operationId: string, active: () => boolean) => {
    try {
      const outcome = await getGitOperation(projectId, operationId);
      if (active() && outcome.state === 'SUCCEEDED') setFinishedOperation(outcome);
    } catch {
      // Nothing to announce: the outcome is unknown.
    }
  }, [projectId]);

  const load = useCallback(async (active: () => boolean) => {
    const seq = ++requestSeq.current;
    // True only while this call is both the latest-started load AND the component/effect is still
    // active — an older in-flight request that resolves after a newer one started is stale.
    const isCurrent = () => active() && seq === requestSeq.current;
    try {
      const result = await getActiveGitOperation(projectId);
      if (!isCurrent()) return;
      const ended = lastActive.current;
      lastActive.current = result.operation;
      setActiveOperation(result.operation);
      setError(null);
      // A remote refresh is never announced, running or done.
      if (ended !== null && ended.kind !== 'FETCH' && ended.id !== result.operation?.id) {
        void announceIfSucceeded(ended.id, active);
      }
    } catch (error_) {
      if (!isCurrent()) return;
      if (error_ instanceof ApiError && NOT_CONNECTED_STATUSES.has(error_.status)) {
        // No connected git repository: not connected, not an error — no activity to show.
        lastActive.current = null;
        setActiveOperation(null);
        setError(null);
      } else {
        setError('Failed to load git activity.');
      }
    }
  }, [projectId, announceIfSucceeded]);

  useEffect(() => {
    if (finishedOperation === null) return;
    const forget = setTimeout(() => setFinishedOperation(null), FINISHED_HELD_MS);
    return () => clearTimeout(forget);
  }, [finishedOperation]);

  useEffect(() => {
    // Gate polling on the project being git-connected. A not-connected project resolves to a clean
    // null state and starts NO interval, so it never fires the endless every-4s 404 a non-git project
    // used to. When it becomes connected later, `enabled` flips true and this effect re-runs to poll.
    if (!enabled) {
      lastActive.current = null;
      setActiveOperation(null);
      setError(null);
      return;
    }
    let active = true;
    void load(() => active);
    // Polls only while the tab is visible; a hidden tab sends nothing and re-reads on its return.
    const stopPolling = startVisibleInterval(() => void load(() => active), POLL_INTERVAL_MS);
    return () => {
      active = false;
      stopPolling();
    };
  }, [load, enabled]);

  return { activeOperation, error, finishedOperation };
}
