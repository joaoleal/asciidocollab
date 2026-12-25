/*
 * @jest-environment jsdom
 */
import type { EditorView } from '@codemirror/view';
import { RenameSuggestionWidget } from '@/lib/codemirror/rename-suggestion/rename-suggestion-widget';
import {
  applyRequestEffect,
  dismissRequestEffect,
  undoRequestEffect,
} from '@/lib/codemirror/rename-suggestion/rename-suggestion-effects';

/** A minimal fake view capturing dispatched effects. */
function fakeView(): { view: EditorView; dispatch: jest.Mock } {
  const dispatch = jest.fn();
  return { view: { dispatch } as unknown as EditorView, dispatch };
}

const sentences = (count: number) => Array.from({ length: count }, (_, index) => `chapter-${index + 1}.adoc: reason.`);
const texts = (root: Element, selector: string) => [...root.querySelectorAll(selector)].map((element) => element.textContent);

describe('RenameSuggestionWidget', () => {
  test('renders old→new, kind and impact, and Apply dispatches the apply request', () => {
    const { view, dispatch } = fakeView();
    const widget = new RenameSuggestionWidget({
      oldName: 'edition', newName: 'release', kind: 'attribute', usageCount: 7, fileCount: 3, collision: false, revalidating: false, status: 'visible',
    });
    const dom = widget.toDOM(view);
    expect(dom.textContent).toContain('edition');
    expect(dom.textContent).toContain('release');
    expect(dom.textContent).toContain('7');
    expect(dom.textContent).toContain('3');
    dom.querySelector<HTMLButtonElement>('[data-testid="rename-suggestion-apply"]')!.click();
    expect(dispatch.mock.calls[0][0].effects.is(applyRequestEffect)).toBe(true);
  });

  test('while revalidating, Apply is disabled and clicking it dispatches nothing', () => {
    const { view, dispatch } = fakeView();
    const widget = new RenameSuggestionWidget({
      oldName: 'edition', newName: 'releases', kind: 'attribute', usageCount: 7, fileCount: 3, collision: false, revalidating: true, status: 'visible',
    });
    const dom = widget.toDOM(view);
    const apply = dom.querySelector<HTMLButtonElement>('[data-testid="rename-suggestion-apply"]')!;
    expect(apply.disabled).toBe(true);
    apply.click();
    // A click routed straight to the listener — an assistive technology activating the control, or a
    // synthetic event — must be refused too, not only the one the browser already suppresses.
    apply.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(dispatch).not.toHaveBeenCalled();
  });

  test('swallows the editor’s own handling of events inside the widget', () => {
    // The buttons manage their own clicks; letting the events reach the editor underneath would move
    // the cursor (or start a selection) every time the author reached for Apply.
    const widget = new RenameSuggestionWidget({
      oldName: 'a', newName: 'b', kind: 'attribute', usageCount: 1, fileCount: 1, collision: false, revalidating: false, status: 'visible',
    });
    expect(widget.ignoreEvent(new MouseEvent('mousedown'))).toBe(true);
  });

  test('keeps the offer compact: shows the ref count but omits the file count for a single file', () => {
    const { view } = fakeView();
    const widget = new RenameSuggestionWidget({
      oldName: 'subdocvar', newName: 'subdocvar2', kind: 'attribute', usageCount: 1, fileCount: 1, collision: false, revalidating: false, status: 'visible',
    });
    const text = widget.toDOM(view).textContent ?? '';
    expect(text).toContain('subdocvar');
    expect(text).toContain('subdocvar2');
    expect(text).toContain('1 ref');
    expect(text).not.toContain('file'); // the noisy "1 file" is dropped in the single-file case
    expect(text).not.toContain('across'); // and the wordy phrasing is gone
  });

  test('collision state warns and offers no Apply', () => {
    const { view } = fakeView();
    const widget = new RenameSuggestionWidget({
      oldName: 'edition', newName: 'intro', kind: 'anchor', usageCount: 2, fileCount: 1, collision: true, revalidating: false, status: 'visible',
    });
    const dom = widget.toDOM(view);
    expect(dom.dataset.collision).toBe('true');
    expect(dom.querySelector('[data-testid="rename-suggestion-apply"]')).toBeNull();
    expect(dom.textContent?.toLowerCase()).toContain('already exists');
  });

  test('applied state Undo dispatches the undo request', () => {
    const { view, dispatch } = fakeView();
    const widget = new RenameSuggestionWidget({
      oldName: 'edition', newName: 'release', kind: 'attribute', usageCount: 7, fileCount: 3, collision: false, revalidating: false, status: 'applied',
    });
    const dom = widget.toDOM(view);
    dom.querySelector<HTMLButtonElement>('[data-testid="rename-suggestion-undo"]')!.click();
    expect(dispatch.mock.calls[0][0].effects.is(undoRequestEffect)).toBe(true);
  });

  test('applied HEADING state offers no Undo (a heading rename cannot be reversed by the tool)', () => {
    const { view } = fakeView();
    const widget = new RenameSuggestionWidget({
      oldName: '_intro', newName: '_overview', kind: 'heading', usageCount: 2, fileCount: 1, collision: false, revalidating: false, status: 'applied',
    });
    const dom = widget.toDOM(view);
    expect(dom.querySelector('[data-testid="rename-suggestion-undo"]')).toBeNull();
    expect(dom.textContent).toContain('Renamed');
    expect(dom.querySelector('[data-testid="rename-suggestion-dismiss"]')).not.toBeNull(); // still dismissable
  });

  test('Dismiss dispatches the dismiss request', () => {
    const { view, dispatch } = fakeView();
    const widget = new RenameSuggestionWidget({
      oldName: 'a', newName: 'b', kind: 'attribute', usageCount: 1, fileCount: 1, collision: false, revalidating: false, status: 'visible',
    });
    widget.toDOM(view).querySelector<HTMLButtonElement>('[data-testid="rename-suggestion-dismiss"]')!.click();
    expect(dispatch.mock.calls[0][0].effects.is(dismissRequestEffect)).toBe(true);
  });

  test('a failure is announced, and shown beside the offer it is about', () => {
    const { view, dispatch } = fakeView();
    const widget = new RenameSuggestionWidget({
      oldName: 'a', newName: 'b', kind: 'attribute', usageCount: 1, fileCount: 1, collision: false, revalidating: false, status: 'visible', failure: 'Try later.',
    });
    const dom = widget.toDOM(view);
    expect(dom.dataset.failed).toBe('true');
    const failure = dom.querySelector('[data-testid="rename-suggestion-failure"]');
    expect(failure?.textContent).toBe('Try later.');
    expect(failure?.getAttribute('role')).toBe('alert');
    const retry = dom.querySelector<HTMLButtonElement>('[data-testid="rename-suggestion-apply"]')!;
    expect(retry.textContent).toBe('Retry');
    retry.click();
    expect(dispatch.mock.calls[0][0].effects.is(applyRequestEffect)).toBe(true);
  });

  test('eq() is true only when the visible data matches (decoration reuse)', () => {
    const data = { oldName: 'a', newName: 'b', kind: 'attribute' as const, usageCount: 1, fileCount: 1, collision: false, revalidating: false, status: 'visible' as const };
    expect(new RenameSuggestionWidget(data).eq(new RenameSuggestionWidget({ ...data }))).toBe(true);
    expect(new RenameSuggestionWidget(data).eq(new RenameSuggestionWidget({ ...data, newName: 'c' }))).toBe(false);
    expect(new RenameSuggestionWidget(data).eq(new RenameSuggestionWidget({ ...data, failure: 'Try later.' }))).toBe(false);
    expect(new RenameSuggestionWidget(data).eq(new RenameSuggestionWidget({ ...data, status: 'undone' }))).toBe(false);
    const left = new RenameSuggestionWidget({ ...data, left: ['A.', 'B.'] });
    expect(left.eq(new RenameSuggestionWidget({ ...data, left: ['A.', 'B.'] }))).toBe(true);
    expect(left.eq(new RenameSuggestionWidget({ ...data, left: ['A.', 'C.'] }))).toBe(false);
    expect(left.eq(new RenameSuggestionWidget({ ...data, left: ['A.'] }))).toBe(false);
    expect(left.eq(new RenameSuggestionWidget(data))).toBe(false);
    expect(left.eq(new RenameSuggestionWidget({ ...data, failureLeft: ['A.', 'B.'] }))).toBe(false);
  });
  describe('places left unchanged', () => {
    const data = {
      oldName: 'edition', newName: 'release', kind: 'attribute' as const, usageCount: 7, fileCount: 3, collision: false, revalidating: false, status: 'applied' as const,
    };

    test('are listed and announced, below what was renamed', () => {
      const dom = new RenameSuggestionWidget({ ...data, left: sentences(2) }).toDOM(fakeView().view);
      expect(dom.textContent).toMatch(/^Renamed.*Some places need a look:/);
      const left = dom.querySelector('[data-testid="rename-suggestion-left"]')!;
      expect(left.getAttribute('role')).toBe('alert');
      expect(texts(left, 'li')).toEqual(sentences(2));
      expect(left.querySelector('details')).toBeNull();
      expect(dom.querySelector('[data-testid="rename-suggestion-undo"]')).not.toBeNull();
    });

    test('are shortened when there are many, with the rest one press away', () => {
      const requestMeasure = jest.fn();
      const view = { requestMeasure } as unknown as EditorView;
      const dom = new RenameSuggestionWidget({ ...data, left: sentences(40) }).toDOM(view);
      expect(texts(dom, '[data-testid="rename-suggestion-left"] > ul > li')).toEqual(sentences(3));
      const more = dom.querySelector('details')!;
      expect(more.open).toBe(false);
      expect(more.querySelector('summary')?.textContent).toBe('and 37 more');
      expect(texts(more, 'li')).toEqual(sentences(40).slice(3));
      more.dispatchEvent(new Event('toggle')); // the box grew, so the editor has to lay out again
      expect(requestMeasure).toHaveBeenCalled();
    });

    test('after an undo, are listed with a button for another try', () => {
      const { view, dispatch } = fakeView();
      const dom = new RenameSuggestionWidget({ ...data, status: 'undone', left: sentences(1) }).toDOM(view);
      expect(dom.textContent).toMatch(/^Undone.*Some places need a look:/);
      expect(dom.textContent).not.toContain('renamed');
      const retry = dom.querySelector<HTMLButtonElement>('[data-testid="rename-suggestion-undo"]')!;
      expect(retry.textContent).toBe('Retry undo');
      retry.click();
      expect(dispatch.mock.calls[0][0].effects.is(undoRequestEffect)).toBe(true);
    });
  });

  test('does not claim a rename when no use of the old name was left', () => {
    const dom = new RenameSuggestionWidget({
      oldName: 'edition', newName: 'release', kind: 'attribute', usageCount: 7, fileCount: 3, collision: false, revalidating: false, status: 'unused',
    }).toDOM(fakeView().view);
    expect(dom.textContent).toContain('No use of edition is left to rename');
    expect(dom.textContent).not.toContain('Renamed');
    expect(dom.querySelector('[data-testid="rename-suggestion-undo"]')).not.toBeNull();
  });

  describe('when the box changes while it is open', () => {
    const data = {
      oldName: 'edition', newName: 'release', kind: 'attribute' as const, usageCount: 7, fileCount: 3, collision: false, revalidating: false, status: 'visible' as const,
    };
    const { view } = fakeView();
    const shownThen = (next: Partial<typeof data> | { status: 'applied' | 'unused' | 'undone' }, pressed?: string) => {
      const from = new RenameSuggestionWidget(data);
      const dom = from.toDOM(view);
      document.body.replaceChildren(dom);
      if (pressed) dom.querySelector<HTMLButtonElement>(`[data-testid="${pressed}"]`)!.focus();
      expect(new RenameSuggestionWidget({ ...data, ...next }).updateDOM(dom, view)).toBe(true);
      return dom;
    };

    test('it is updated in place, so a screen reader hears the change', () => {
      const dom = shownThen({ status: 'applied' });
      expect(dom.isConnected).toBe(true);
      expect(dom.getAttribute('role')).toBe('status');
      expect(dom.textContent).toContain('Renamed');
      expect(dom.querySelector('[data-testid="rename-suggestion-apply"]')).toBeNull();
    });

    test('the keyboard stays on the button, or goes to the box when that is gone', () => {
      shownThen({ usageCount: 8 }, 'rename-suggestion-dismiss');
      expect((document.activeElement as HTMLElement).dataset.testid).toBe('rename-suggestion-dismiss');
      // Not to the undo button: pressing the same key twice would take the rename back at once.
      const dom = shownThen({ status: 'applied' }, 'rename-suggestion-apply');
      expect(document.activeElement).toBe(dom);
    });

    test('focus elsewhere is left alone', () => {
      shownThen({ status: 'applied' });
      expect(document.activeElement).toBe(document.body);
    });
  });
});
