'use client';

import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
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
 * `items` with the one item `previous` had and `items` lacks put back in its place, or `null` when the
 * change is anything other than exactly one removal.
 */
function withRemovedItem<T>(previous: readonly T[], items: readonly T[], keyOf: (item: T) => string): readonly T[] | null {
  const now = new Set(items.map(keyOf));
  const before = new Set(previous.map(keyOf));
  const removed = previous.filter((item) => !now.has(keyOf(item)));
  if (removed.length !== 1 || items.some((item) => !before.has(keyOf(item)))) return null;
  const at = previous.indexOf(removed[0]);
  return [...items.slice(0, at), removed[0], ...items.slice(at)];
}

/**
 * When exactly one item leaves a list, slides the items after it up from where they were into the
 * gap, instead of jumping. Moves only `transform`, so nothing is laid out again while it runs. Any
 * other change (several items at once, an addition) just renders: animating it would be motion that
 * explains nothing.
 *
 * The positions are read from the page just before the item goes: for one render that is never
 * painted, the list keeps the leaving item, so a card that grew since the last change is measured
 * as it is now. Renders that change no key measure nothing.
 *
 * @param list - The list whose direct children carry `data-flip-key`.
 * @param items - The items in order, as they are now.
 * @param keyOf - The key each item's child carries in `data-flip-key`.
 * @returns The items to render: `items`, or for that one unpainted render, `items` with the leaving one.
 */
export function useFlipOnRemoval<T>(list: RefObject<HTMLElement | null>, items: readonly T[], keyOf: (item: T) => string): readonly T[] {
  const signature = JSON.stringify(items.map(keyOf));
  const [seen, setSeen] = useState({ signature, items });
  const [outgoing, setOutgoing] = useState<readonly T[] | null>(null);
  const tops = useRef<Map<string, number> | null>(null);

  // Adjusting state while rendering, when the keys change: React renders again at once, before committing.
  if (seen.signature !== signature) {
    setSeen({ signature, items });
    setOutgoing(prefersReducedMotion() ? null : withRemovedItem(seen.items, items, keyOf));
  }

  // The list still holds the leaving item: measure, then let it go before the browser paints.
  useLayoutEffect(() => {
    if (outgoing === null) return;
    tops.current = list.current === null ? null : measure(list.current);
    setOutgoing(null);
  }, [outgoing, list]);

  // The item is gone: start each row below from where it was.
  useLayoutEffect(() => {
    const before = tops.current;
    const element = list.current;
    if (outgoing !== null || before === null || element === null) return;
    tops.current = null;
    const now = measure(element);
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
  }, [outgoing, list]);

  return outgoing ?? items;
}
