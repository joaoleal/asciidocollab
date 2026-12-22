'use client';

import { useEffect, useRef, useState } from 'react';

/** How long work runs before its indicator appears, in ms. Shorter work never shows one. */
export const INDICATOR_DELAY_MS = 300;
/** How long an indicator stays once shown, in ms, so it never blinks on and straight off. */
export const INDICATOR_MINIMUM_MS = 400;

/**
 * Follows `on` with a delay before turning on and a minimum time on, for a busy indicator that should
 * neither appear for work that finishes at once nor flash for a moment when the work ends just after it
 * appeared.
 *
 * @param on - Whether the work is running now.
 * @param delayMs - How long `on` must hold before the result turns on.
 * @param minimumMs - How long the result stays on once it has turned on.
 * @returns Whether to show the indicator.
 */
export function useDelayedFlag(on: boolean, delayMs = INDICATOR_DELAY_MS, minimumMs = INDICATOR_MINIMUM_MS): boolean {
  const [shown, setShown] = useState(false);
  const shownAt = useRef(0);

  useEffect(() => {
    if (on && !shown) {
      const timer = setTimeout(() => {
        shownAt.current = Date.now();
        setShown(true);
      }, delayMs);
      return () => clearTimeout(timer);
    }
    if (!on && shown) {
      const remaining = minimumMs - (Date.now() - shownAt.current);
      const timer = setTimeout(() => setShown(false), Math.max(remaining, 0));
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [on, shown, delayMs, minimumMs]);

  return shown;
}
