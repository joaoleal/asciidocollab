'use client';

import { useCallback, useState } from 'react';

/** How a diff is laid out: two synchronized panes, or one pane with the changes inline. */
export type DiffViewMode = 'split' | 'unified';

/** Where the chosen layout is remembered, per browser. */
export const DIFF_VIEW_MODE_STORAGE_KEY = 'asciidocollab.git.diffViewMode';

/** Reads the remembered layout, defaulting to side by side when there is none (or storage is unavailable). */
function readStoredMode(): DiffViewMode {
  try {
    return localStorage.getItem(DIFF_VIEW_MODE_STORAGE_KEY) === 'unified' ? 'unified' : 'split';
  } catch {
    return 'split';
  }
}

/**
 * The diff layout the user last chose, remembered in this browser so every diff opens the way they
 * left the previous one. A storage failure (private mode, quota) only costs the memory, never the
 * switch itself.
 *
 * @returns The current layout and a setter that also remembers it.
 */
export function useDiffViewMode(): [DiffViewMode, (mode: DiffViewMode) => void] {
  const [mode, setMode] = useState<DiffViewMode>(readStoredMode);
  const remember = useCallback((next: DiffViewMode) => {
    setMode(next);
    try {
      localStorage.setItem(DIFF_VIEW_MODE_STORAGE_KEY, next);
    } catch {
      // Not remembered for next time; the layout still changes now.
    }
  }, []);
  return [mode, remember];
}
