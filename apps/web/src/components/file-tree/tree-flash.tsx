'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

/** How long to wait for a flashed row to appear before giving up on it, in ms. */
export const FLASH_WAIT_MS = 5000;

/** The row the user just created or renamed, and the calls that set and clear it. */
export interface TreeFlash {
  /** The node whose row is flashing now, if any. Only one row flashes at a time. */
  flashing: string | null;
  /**
   * Marks a row to flash; it flashes as soon as it is in the tree.
   *
   * @param nodeId - The node the user just created or renamed.
   */
  flash: (nodeId: string) => void;
  /**
   * Clears a row once it has finished flashing.
   *
   * @param nodeId - The node whose flash ended.
   */
  settle: (nodeId: string) => void;
}

const TreeFlashContext = createContext<TreeFlash>({ flashing: null, flash: () => {}, settle: () => {} });

/**
 * Owns the one-row flash that shows where a file the user just created or renamed landed. Only the
 * user's own single-file actions call `flash`; uploads, pulls and other people's changes never do, so a
 * bulk change never lights up the tree.
 *
 * @returns The flash state to hand to {@link TreeFlashProvider}.
 */
export function useTreeFlashState(): TreeFlash {
  const [flashing, setFlashing] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const settle = useCallback((nodeId: string) => {
    setFlashing((current) => (current === nodeId ? null : current));
  }, []);

  const flash = useCallback((nodeId: string) => {
    clearTimeout(timer.current);
    setFlashing(nodeId);
    // A row that never appears (its folder is collapsed) must not keep the flash armed forever.
    timer.current = setTimeout(() => settle(nodeId), FLASH_WAIT_MS);
  }, [settle]);

  useEffect(() => () => clearTimeout(timer.current), []);

  return useMemo(() => ({ flashing, flash, settle }), [flashing, flash, settle]);
}

/** Gives the tree's rows and actions the flash state. */
export const TreeFlashProvider = TreeFlashContext.Provider;

/**
 * Reads the tree's flash state.
 *
 * @returns The row flashing now and the calls that set and clear it.
 */
export function useTreeFlash(): TreeFlash {
  return useContext(TreeFlashContext);
}
