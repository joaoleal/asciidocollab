'use client';

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { MOTION_EASE, MOTION_MOVE_MS, prefersReducedMotion } from '@/lib/motion/input-modality';
import type { FileTreeNode } from './types';

/** How long to wait for a flashed row to appear before giving up on it, in ms. */
export const FLASH_WAIT_MS = 5000;
/** How long a removed row takes to fade out, in ms; the `row-leave` keyframes in CSS. */
export const ROW_LEAVE_MS = 150;
/**
 * The most separate additions, or removals, one update may carry and still be animated. A pull or an
 * upload that changes more than this renders without motion: a tree full of flashes explains nothing.
 * A folder added or removed with everything in it counts once.
 */
export const ANIMATED_CHANGE_LIMIT = 5;
/**
 * The window, in ms, over which changes add up against {@link ANIMATED_CHANGE_LIMIT}. An upload or a
 * bulk delete reaches the tree as one event per item, each its own update, so a per-update count alone
 * would let every one of them flash.
 */
export const CHANGE_BURST_MS = 1000;

/** Rows that are flashing or fading out, and the calls that set and clear a flash. */
export interface TreeFlash {
  /** The nodes whose rows are flashing now. */
  flashing: ReadonlySet<string>;
  /** The nodes whose rows are fading out because the node was removed. */
  leaving: ReadonlySet<string>;
  /**
   * Marks a row to flash; it flashes as soon as it is in the tree.
   *
   * @param nodeId - The node that just appeared or was renamed.
   */
  flash: (nodeId: string) => void;
  /**
   * Clears a row once it has finished flashing.
   *
   * @param nodeId - The node whose flash ended.
   */
  settle: (nodeId: string) => void;
}

const EMPTY: ReadonlySet<string> = new Set();
const TreeFlashContext = createContext<TreeFlash>({ flashing: EMPTY, leaving: EMPTY, flash: () => {}, settle: () => {} });

/** Every node under `root` by id, the root itself excluded. */
function nodesUnder(root: FileTreeNode): Map<string, FileTreeNode> {
  const nodes = new Map<string, FileTreeNode>();
  const walk = (node: FileTreeNode) => {
    for (const child of node.children) {
      nodes.set(child.id, child);
      walk(child);
    }
  };
  walk(root);
  return nodes;
}

/** The ids in `from` missing from `against`, and of those the ones whose parent is not missing too. */
function difference(from: Map<string, FileTreeNode>, against: Map<string, FileTreeNode>) {
  const all = new Set([...from.keys()].filter((id) => !against.has(id)));
  const roots = [...all].filter((id) => {
    const parentId = from.get(id)?.parentId;
    return parentId === null || parentId === undefined || !all.has(parentId);
  });
  return { all, roots };
}

/** Each rendered row's top edge, relative to the tree's own top. */
function rowTops(container: HTMLElement): Map<string, number> {
  const top = container.getBoundingClientRect().top;
  const tops = new Map<string, number>();
  for (const row of container.querySelectorAll<HTMLElement>('[data-node-id]')) {
    if (row.dataset.nodeId !== undefined) tops.set(row.dataset.nodeId, row.getBoundingClientRect().top - top);
  }
  return tops;
}

/**
 * Animates what changes in the file tree, whoever changed it: a node that appears flashes its row
 * once; a node that goes fades out, then the rows below slide up into the gap on transforms only.
 * The very first tree, a different project, or more than {@link ANIMATED_CHANGE_LIMIT} changes within
 * {@link CHANGE_BURST_MS} render at once. A move or a rename keeps the node's id, so it is not an
 * appearance; the user's own
 * rename flashes through `flash`.
 *
 * @param tree - The tree as it is now.
 * @param container - The element the rows render in, for the slide.
 * @returns The tree to render (the previous one while a removal fades out), and the flash state.
 */
export function useTreeMotion(
  tree: FileTreeNode | null,
  container: RefObject<HTMLElement | null>,
): { shownTree: FileTreeNode | null; motion: TreeFlash } {
  const [shownTree, setShownTree] = useState(tree);
  const [flashing, setFlashing] = useState<ReadonlySet<string>>(EMPTY);
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(EMPTY);
  const previous = useRef(tree);
  // The tree on screen, which lags `tree` while a removal fades out.
  const shown = useRef(tree);
  const exit = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flashTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  // When each recent change happened, for the burst count.
  const burst = useRef<number[]>([]);
  // Row positions just before a removal is taken out, for the slide that follows it.
  const topsBeforeRemoval = useRef<Map<string, number> | null>(null);

  const settle = useCallback((nodeId: string) => {
    clearTimeout(flashTimers.current.get(nodeId));
    flashTimers.current.delete(nodeId);
    setFlashing((current) => {
      if (!current.has(nodeId)) return current;
      const next = new Set(current);
      next.delete(nodeId);
      return next;
    });
  }, []);

  const settleAll = useCallback(() => {
    for (const timer of flashTimers.current.values()) clearTimeout(timer);
    flashTimers.current.clear();
    setFlashing(EMPTY);
  }, []);

  const flash = useCallback((nodeId: string) => {
    clearTimeout(flashTimers.current.get(nodeId));
    setFlashing((current) => new Set(current).add(nodeId));
    // A row that never appears (its folder is collapsed) must not keep its flash armed forever.
    flashTimers.current.set(nodeId, setTimeout(() => settle(nodeId), FLASH_WAIT_MS));
  }, [settle]);

  useLayoutEffect(() => {
    const before = previous.current;
    const onScreen = shown.current;
    previous.current = tree;
    // Shows the latest tree. A pending exit shows it too, whatever arrived since it was armed.
    const reveal = () => {
      clearTimeout(exit.current);
      exit.current = undefined;
      shown.current = previous.current;
      setLeaving(EMPTY);
      setShownTree(previous.current);
    };
    if (before === null || onScreen === null || tree === null || before.id !== tree.id) {
      burst.current = [];
      reveal();
      return;
    }
    const afterNodes = nodesUnder(tree);
    const beforeNodes = nodesUnder(before);
    const arrived = difference(afterNodes, beforeNodes);
    // Removals count against the tree on screen, so a row still fading from an earlier removal keeps fading.
    const removed = difference(nodesUnder(onScreen), afterNodes);

    const now = Date.now();
    const changes = arrived.roots.length + difference(beforeNodes, afterNodes).roots.length;
    burst.current = [...burst.current.filter((at) => now - at < CHANGE_BURST_MS), ...Array.from({ length: changes }, () => now)];
    const calm = burst.current.length <= ANIMATED_CHANGE_LIMIT;

    if (calm) for (const id of arrived.roots) flash(id);
    else settleAll();

    if (removed.roots.length === 0 || !calm || removed.roots.length > ANIMATED_CHANGE_LIMIT) {
      reveal();
      return;
    }
    // Keep the rows on screen while they fade, then take them out. A later removal joins the fade
    // under way; nothing that arrives meanwhile pushes the deadline back.
    setLeaving(removed.all);
    exit.current ??= setTimeout(() => {
      topsBeforeRemoval.current = container.current === null ? null : rowTops(container.current);
      reveal();
    }, ROW_LEAVE_MS);
  }, [tree, flash, settleAll, container]);

  // The rows below the removed ones start where they were and slide up into the gap.
  useLayoutEffect(() => {
    const before = topsBeforeRemoval.current;
    topsBeforeRemoval.current = null;
    const element = container.current;
    if (before === null || element === null || prefersReducedMotion()) return;
    const after = rowTops(element);
    for (const row of element.querySelectorAll<HTMLElement>('[data-node-id]')) {
      const id = row.dataset.nodeId;
      const from = id === undefined ? undefined : before.get(id);
      const to = id === undefined ? undefined : after.get(id);
      if (from === undefined || to === undefined || from - to <= 0 || typeof row.animate !== 'function') continue;
      row.animate([{ transform: `translateY(${from - to}px)` }, { transform: 'translateY(0)' }], { duration: MOTION_MOVE_MS, easing: MOTION_EASE });
    }
  }, [shownTree, container]);

  useEffect(() => {
    const timers = flashTimers.current;
    return () => {
      clearTimeout(exit.current);
      for (const timer of timers.values()) clearTimeout(timer);
    };
  }, []);

  const motion = useMemo(() => ({ flashing, leaving, flash, settle }), [flashing, leaving, flash, settle]);
  return { shownTree, motion };
}

/** Gives the tree's rows and actions the flash state. */
export const TreeFlashProvider = TreeFlashContext.Provider;

/**
 * Reads the tree's flash state.
 *
 * @returns The rows flashing and fading now, and the calls that set and clear a flash.
 */
export function useTreeFlash(): TreeFlash {
  return useContext(TreeFlashContext);
}
