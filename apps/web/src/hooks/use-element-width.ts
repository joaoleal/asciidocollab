import { useLayoutEffect, useState } from 'react';
import type { RefObject } from 'react';

/**
 * Reports an element's drawn width now and on every resize, null while it has no layout. Measuring at once, from a
 * layout effect, is what keeps a control that does not fit from ever being painted.
 *
 * @param element - The element measured.
 * @param setWidth - Receives each width.
 * @returns Stops following the element, or undefined where there is no `ResizeObserver`.
 */
function followWidth(element: HTMLElement, setWidth: (width: number | null) => void): (() => void) | undefined {
  const measure = () => setWidth(element.offsetWidth === 0 ? null : element.offsetWidth);
  measure();
  if (typeof ResizeObserver === 'undefined') return undefined;
  const observer = new ResizeObserver(measure);
  observer.observe(element);
  return () => observer.disconnect();
}

/**
 * Follows how wide an element is drawn, for a layout that CSS alone cannot adapt, such as showing a
 * different control when there is little room. For an element that is there for the component's whole life; one that
 * comes, goes or is replaced needs `useWidthOf`.
 *
 * @param elementReference - The element to follow.
 * @returns Its width in CSS pixels, or null until it has been laid out.
 */
export function useElementWidth(elementReference: RefObject<HTMLElement | null>): number | null {
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const element = elementReference.current;
    return element === null ? undefined : followWidth(element, setWidth);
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
      return undefined;
    }
    return followWidth(element, setWidth);
  }, [element]);
  return width;
}
