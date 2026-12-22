/** Test helpers for code that reads the reduced-motion preference or runs Web Animations. */

/**
 * Makes `window.matchMedia` answer the reduced-motion query with `reduce`, until the returned restore runs.
 *
 * @param reduce - Whether the simulated system asks for less motion.
 * @returns A function that puts the previous `matchMedia` back.
 */
export function setReducedMotion(reduce: boolean): () => void {
  const previous = window.matchMedia;
  window.matchMedia = (query: string): MediaQueryList => ({
    matches: reduce && query.includes('prefers-reduced-motion: reduce'),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  });
  return () => {
    window.matchMedia = previous;
  };
}

/** One call to `Element.prototype.animate` that a test captured. */
export interface RecordedAnimation {
  element: Element;
  keyframes: Keyframe[];
  options: KeyframeAnimationOptions | undefined;
}

/**
 * Replaces `Element.prototype.animate`, which jsdom lacks, with a recorder whose animations finish at once.
 *
 * @returns The recorded calls and a function that removes the recorder.
 */
export function recordAnimations(): { calls: RecordedAnimation[]; restore: () => void } {
  const calls: RecordedAnimation[] = [];
  const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'animate');
  Object.defineProperty(Element.prototype, 'animate', {
    configurable: true,
    writable: true,
    value(this: Element, keyframes: Keyframe[], options?: KeyframeAnimationOptions) {
      calls.push({ element: this, keyframes, options });
      return { cancel: () => {}, finished: Promise.resolve(), onfinish: null };
    },
  });
  return {
    calls,
    restore: () => {
      if (descriptor) Object.defineProperty(Element.prototype, 'animate', descriptor);
      else Reflect.deleteProperty(Element.prototype, 'animate');
    },
  };
}

/**
 * Gives `element` a fixed box, since jsdom lays nothing out.
 *
 * @param element - Element whose `getBoundingClientRect` and `offset*` sizes to fake.
 * @param box - Position and size in CSS pixels.
 * @param box.left - Distance from the left edge.
 * @param box.top - Distance from the top edge.
 * @param box.width - Width.
 * @param box.height - Height.
 */
export function placeBox(element: Element, box: { left: number; top: number; width: number; height: number }): void {
  element.getBoundingClientRect = () => DOMRect.fromRect({ x: box.left, y: box.top, width: box.width, height: box.height });
}
