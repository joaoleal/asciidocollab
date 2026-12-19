'use client';

/**
 * Loads each file's git status (modified, staged, untracked, …) for the project's file tree, so the
 * tree can show a per-file badge. This is a read-only display enhancement, not core to the tree: a
 * project with no connected git repository must render its file tree exactly as before, with no
 * badges and no error surfaced.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { getGitTreeStatus } from '@/lib/api/git';
import { ApiError } from '@/lib/api/transport';
import type { FileGitStatus } from '@asciidocollab/shared';

/** ApiError status codes that mean "this project has no connected git repository" — not a failure. */
const NOT_CONNECTED_STATUSES: ReadonlySet<number> = new Set([404]);

/** The project's per-file git status map and the load state, for the file-tree badges. */
export interface UseGitTreeStatus {
  /** Git status per file, keyed by file node id. Empty when the project has no connected git repo. */
  statusByFileNodeId: Record<string, FileGitStatus>;
  /** True while the status map is loading. */
  loading: boolean;
  /**
   * A genuinely unexpected load failure. A project with no connected git repository (404) is NOT an
   * error — it simply resolves to an empty map — so this stays null in that case.
   */
  error: string | null;
  /** Reloads the status map — for use after a commit changes which files carry which status. */
  refetch: () => Promise<void>;
}

/**
 * React hook returning the project's per-file git status map for the file-tree badges.
 *
 * @param projectId - The project whose file statuses to load.
 * @param enabled - Whether to read at all. False for a project known not to be connected (see
 *   `useGitConnection`): the map is then empty and no 404 is ever requested.
 * @returns The map and its load state.
 */
export function useGitTreeStatus(projectId: string, enabled: boolean = true): UseGitTreeStatus {
  const [statusByFileNodeId, setStatusByFileNodeId] = useState<Record<string, FileGitStatus>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestSeq = useRef(0);

  const load = useCallback(async (active: () => boolean) => {
    const seq = ++requestSeq.current;
    const isCurrent = () => active() && seq === requestSeq.current;
    setLoading(true);
    setError(null);
    try {
      const result = await getGitTreeStatus(projectId);
      if (isCurrent()) {
        setStatusByFileNodeId(result.statusByFileNodeId);
      }
    } catch (error_) {
      if (!isCurrent()) return;
      if (error_ instanceof ApiError && NOT_CONNECTED_STATUSES.has(error_.status)) {
        // No connected git repository: an empty map, not an error — badges simply don't appear.
        setStatusByFileNodeId({});
      } else {
        // A transient failure (network hiccup, 5xx). Keep whatever badges are already on screen —
        // the map is refreshed on its own while people edit, so one failed read must not wipe every
        // badge until the next one succeeds. The very first load has nothing to keep, so it stays empty.
        setError('Failed to load git status.');
      }
    } finally {
      if (isCurrent()) {
        setLoading(false);
      }
    }
  }, [projectId]);

  useEffect(() => {
    if (!enabled) {
      requestSeq.current += 1;
      setStatusByFileNodeId({});
      setError(null);
      setLoading(false);
      return undefined;
    }
    let active = true;
    void load(() => active);
    return () => {
      active = false;
    };
  }, [load, enabled]);

  const refetch = useCallback(() => (enabled ? load(() => true) : Promise.resolve()), [load, enabled]);

  return { statusByFileNodeId, loading, error, refetch };
}
