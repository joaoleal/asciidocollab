import '@testing-library/jest-dom';
import * as jestDomMatchers from '@testing-library/jest-dom/matchers';
import { TextEncoder, TextDecoder } from 'node:util';
import { installStallTolerantWait } from './helpers/stall-tolerant-wait';

installStallTolerantWait();

// jsdom does not expose the TextEncoder/TextDecoder globals that Node and browsers provide. Modules
// that encode text to bytes at import time (e.g. the PDF package's VFS population) need them present
// before they load, so provide them here guarded (Node's test env already defines them globally).
if (typeof globalThis.TextEncoder !== 'function') {
  Object.defineProperty(globalThis, 'TextEncoder', { writable: true, value: TextEncoder });
}
if (typeof globalThis.TextDecoder !== 'function') {
  Object.defineProperty(globalThis, 'TextDecoder', { writable: true, value: TextDecoder });
}

// jsdom does not implement matchMedia; provide a safe default so components that
// read the OS colour-scheme preference (via useTheme) can render in tests. Tests
// that assert on specific media-query behaviour still override this locally.
if (typeof globalThis.matchMedia !== 'function') {
  Object.defineProperty(globalThis, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

// jsdom has no layout engine and leaves `Range.getClientRects` / `Range.getBoundingClientRect`
// unimplemented. CodeMirror reads them in its requestAnimationFrame measure cycle, which normally
// returns early in jsdom (the editor has no size, so it is "not in view") — except when a scroll
// target is pending: any `EditorView.scrollIntoView` (revealing a diff line, navigating to a merge
// conflict) makes the measure run on into `measureTextSize`, which calls `getClientRects` on a text
// range. That throws inside the rAF callback, and the uncaught error lands on whichever test happens
// to be running when the frame fires — a failure that comes and goes with machine load. Empty
// rects are what a zero-size layout would report, so every suite gets the same behaviour.
if (typeof Range !== 'undefined') {
  if (typeof Range.prototype.getClientRects !== 'function') {
    const noRects: DOMRect[] = [];
    Range.prototype.getClientRects = function getClientRects(): DOMRectList {
      const list: DOMRectList = Object.assign(noRects, { item: () => null });
      return list;
    };
  }
  if (typeof Range.prototype.getBoundingClientRect !== 'function') {
    Range.prototype.getBoundingClientRect = () => new DOMRect();
  }
}

// jsdom lacks the pointer-capture and scrolling methods Radix's select calls when its list opens.
if (typeof Element !== 'undefined') {
  if (typeof Element.prototype.hasPointerCapture !== 'function') Element.prototype.hasPointerCapture = () => false;
  if (typeof Element.prototype.scrollIntoView !== 'function') Element.prototype.scrollIntoView = () => {};
}

// The app's buttons use `aria-disabled` instead of `disabled` so they stay focusable and can say why
// they cannot be pressed (`components/ui/button.tsx`, whose own test proves presses are swallowed).
// jest-dom's `toBeDisabled`/`toBeEnabled` look at the native attribute only, which would turn every
// `toBeEnabled()` on such a button into an assertion that can never fail. Both therefore also honour
// `aria-disabled`, exactly as Playwright's matchers of the same name do.
expect.extend({
  toBeDisabled(element: HTMLElement) {
    const native = jestDomMatchers.toBeDisabled.call(this, element);
    const pass = native.pass || element.getAttribute('aria-disabled') === 'true';
    return { pass, message: native.message };
  },
  toBeEnabled(element: HTMLElement) {
    const native = jestDomMatchers.toBeEnabled.call(this, element);
    const pass = native.pass && element.getAttribute('aria-disabled') !== 'true';
    return { pass, message: native.message };
  },
});
