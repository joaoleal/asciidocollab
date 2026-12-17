import { act, render, screen } from '@testing-library/react';
import { FileListPane } from '@/components/git/file-list-pane';
import { FILE_ROW_HEIGHT } from '@/components/git/file-list';

const entries = (count: number) => Array.from({ length: count }, (_, index) => ({ path: `part-${index}.adoc` }));
const BORDERS = 2;

/** The box around the list, which carries the sizes. */
const paneOf = (label: string) => screen.getByRole('tree', { name: label }).closest('[data-file-list-pane]');

describe('FileListPane', () => {
  test('asks for exactly the room of a short list and never gives it up, so there is no empty box', () => {
    render(<FileListPane entries={entries(2)} view="list" label="Files" />);
    const height = `${2 * FILE_ROW_HEIGHT + BORDERS}px`;
    expect(paneOf('Files')).toHaveStyle({ flexBasis: height, minHeight: height });
  });

  test('stops growing with a long list and keeps a minimum when space is short', () => {
    render(<FileListPane entries={entries(2000)} view="list" label="Files" maxHeight={300} />);
    expect(paneOf('Files')).toHaveStyle({ flexBasis: '300px', minHeight: `${4 * FILE_ROW_HEIGHT + BORDERS}px` });
  });

  test('follows the list when folders collapse or the layout changes', () => {
    const observed = new Map<Element, () => void>();
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class implements ResizeObserver {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element) {
        observed.set(target, () => this.callback([], this));
      }
      unobserve() {}
      disconnect() {}
    };
    try {
      render(<FileListPane entries={entries(8)} view="tree" label="Files" />);
      const content = screen.getByRole('tree', { name: 'Files' }).firstElementChild;
      if (!(content instanceof HTMLElement)) throw new TypeError('the list has no content box');
      Object.defineProperty(content, 'offsetHeight', { configurable: true, value: 3 * FILE_ROW_HEIGHT });
      act(() => observed.get(content)?.());
      expect(paneOf('Files')).toHaveStyle({ flexBasis: `${3 * FILE_ROW_HEIGHT + BORDERS}px` });
    } finally {
      globalThis.ResizeObserver = original;
    }
  });
});
