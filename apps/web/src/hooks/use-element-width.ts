import { useLayoutEffect, useState } from 'react';
import type { RefObject } from 'react';

/**
 * Follows how wide an element is drawn, for a layout that CSS alone cannot adapt, such as showing a
 * different control when there is little room.
 *
 * @param elementReference - The element to follow.
 * @returns Its width in CSS pixels, or null until it has been laid out.
 */
export function useElementWidth(elementReference: RefObject<HTMLElement | null>): number | null {
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const element = elementReference.current;
    if (element === null) return;
    const measure = () => setWidth(element.offsetWidth === 0 ? null : element.offsetWidth);
    // Before the first paint, so the control that does not fit is never shown.
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [elementReference]);
  return width;
}
