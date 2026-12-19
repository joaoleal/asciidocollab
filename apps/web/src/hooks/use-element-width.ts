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

/**
 * Follows how wide an element is drawn, for an element that appears, disappears or is replaced while its component
 * stays mounted. Hand it the element itself, kept in state by a callback ref (`ref={setElement}`): a ref object does
 * not tell a hook that it now points somewhere else, so the width would stay that of the first element, or never come.
 *
 * @param element - The element to follow, or null while there is none.
 * @returns Its width in CSS pixels, or null while there is no element or it has not been laid out.
 */
export function useWidthOf(element: HTMLElement | null): number | null {
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (element === null) {
      setWidth(null);
      return;
    }
    const measure = () => setWidth(element.offsetWidth === 0 ? null : element.offsetWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return width;
}
