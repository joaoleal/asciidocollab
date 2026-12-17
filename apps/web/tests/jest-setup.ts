import '@testing-library/jest-dom';
import { TextEncoder, TextDecoder } from 'node:util';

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
