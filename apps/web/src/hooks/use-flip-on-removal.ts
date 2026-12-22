'use client';

import { useLayoutEffect, useRef, type RefObject } from 'react';
import { MOTION_EASE, MOTION_MOVE_MS, prefersReducedMotion } from '@/lib/motion/input-modality';

/** The attribute that names each animated child of the list; its value is the child's key. */
export const FLIP_KEY_ATTRIBUTE = 'data-flip-key';

/** Each keyed child's top edge, relative to the list's own top, so scrolling the list does not count. */
function measure(list: HTMLElement): Map<string, number> {
  const top = list.getBoundingClientRect().top;
  const tops = new Map<string, number>();
  for (const child of list.querySelectorAll<HTMLElement>(`:scope > [${FLIP_KEY_ATTRIBUTE}]`)) {
    const key = child.getAttribute(FLIP_KEY_ATTRIBUTE);
    if (key !== null) tops.set(key, child.getBoundingClientRect().top - top);
  }
  return tops;
}

/**
 * When exactly one child leaves a list, slides the children after it up from where they were into
 * the gap, instead of jumping. Moves only `transform`, so nothing is laid out again while it runs.
 * Any other change (several items at once, an addition) just renders: animating it would be motion
 * that explains nothing.
 *
 * @param list - The list whose direct children carry `data-flip-key`.
 * @param keys - The children's keys in order, as rendered now.
 */
export function useFlipOnRemoval(list: RefObject<HTMLElement | null>, keys: readonly string[]): void {
  const previousKeys = useRef<readonly string[]>(keys);
  const previousTops = useRef(new Map<string, number>());

  useLayoutEffect(() => {
    const element = list.current;
    if (element === null) return;
    const before = previousTops.current;
    const now = measure(element);
    const removed = previousKeys.current.filter((key) => !keys.includes(key));
    const added = keys.filter((key) => !previousKeys.current.includes(key));
    previousKeys.current = keys;
    previousTops.current = now;
    if (removed.length !== 1 || added.length > 0 || prefersReducedMotion()) return;
    for (const child of element.querySelectorAll<HTMLElement>(`:scope > [${FLIP_KEY_ATTRIBUTE}]`)) {
      const key = child.getAttribute(FLIP_KEY_ATTRIBUTE);
      const from = key === null ? undefined : before.get(key);
      const to = key === null ? undefined : now.get(key);
      if (from === undefined || to === undefined || typeof child.animate !== 'function') continue;
      const shift = from - to;
      if (shift <= 0) continue;
      child.animate(
        [{ transform: `translateY(${shift}px)` }, { transform: 'translateY(0)' }],
        { duration: MOTION_MOVE_MS, easing: MOTION_EASE },
      );
    }
  }, [list, keys]);
}
