import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { answerSuggestionCommand, BAR_CLOSE_DELAY_MS, BAR_OPEN_DELAY_MS } from '@/lib/codemirror/suggestion-bar';
import { setSuggestionsEffect, suggestionDecorations, type EditorSuggestion } from '@/lib/codemirror/suggestion-decorations';
import type { SuggestionDecision } from '@/lib/codemirror/suggestion-widgets';

const DOC = 'The old text stands here. And another one.';

let view: EditorView;
let decided: [string, SuggestionDecision][];

/** Notes a decision made in the bar. */
function decide(id: string, decision: SuggestionDecision): void {
  decided.push([id, decision]);
}

/** A suggestion that replaces `before`, found in the document, with `after`. */
function suggest(before: string, after: string, more: Partial<EditorSuggestion> = {}): EditorSuggestion {
  const from = DOC.indexOf(before);
  return { id: 's1', version: 'v1', from, to: from + before.length, change: { before, after }, author: 'Writer', state: 'open', ...more };
}

/** Shows suggestions, to someone who may decide unless said otherwise. */
function show(suggestions: EditorSuggestion[], canDecide = true): void {
  view.dispatch({ effects: setSuggestionsEffect.of({ suggestions, canDecide }) });
}

/** The bar on screen, if any. */
function bar(): HTMLElement | null {
  return view.dom.querySelector('[data-testid="suggestion-bar"]');
}

/** The names of the bar's buttons that can be pressed. */
function answers(): (string | null)[] {
  return [...(bar()?.querySelectorAll('button:not(:disabled)') ?? [])].map((button) => button.textContent);
}

/** The bar's button with an accessible name. */
function button(name: string): HTMLButtonElement {
  const found = [...(bar()?.querySelectorAll('button') ?? [])].find((element) => element.getAttribute('aria-label') === name);
  if (found === undefined) throw new Error(`no button “${name}”`);
  return found;
}

/** The texts of the elements with a class. */
function texts(className: string): (string | null)[] {
  return [...view.dom.querySelectorAll(`.${className}`)].map((element) => element.textContent);
}

/** Sends a pointer event of one kind of pointer. */
function pointer(type: string, target: Element, pointerType = 'mouse'): void {
  const event = new MouseEvent(type, { bubbles: type !== 'pointerleave' });
  Object.defineProperty(event, 'pointerType', { value: pointerType });
  target.dispatchEvent(event);
}

/** Rests the pointer on something for as long as a bar takes to open or close. */
function rest(target: Element): void {
  pointer('pointerover', target);
  jest.advanceTimersByTime(Math.max(BAR_OPEN_DELAY_MS, BAR_CLOSE_DELAY_MS));
}

/** The struck text of the first suggestion. */
function change(): Element {
  const found = view.dom.querySelector('.cm-suggestion-removed');
  if (found === null) throw new Error('no change is drawn');
  return found;
}

/** Presses a key where the keyboard focus is. */
function press(key: string): void {
  document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

/** Puts the cursor somewhere, with the keyboard focus in the editor. */
function moveCursor(position: number): void {
  view.focus();
  view.dispatch({ selection: { anchor: position } });
  jest.runOnlyPendingTimers();
}

beforeEach(() => {
  jest.useFakeTimers();
  decided = [];
  view = new EditorView({ state: EditorState.create({ doc: DOC, extensions: [suggestionDecorations(() => decide)] }), parent: document.body });
});

afterEach(() => {
  view.destroy();
  jest.useRealTimers();
});

describe('the bar and the pointer', () => {
  it('shows who suggests the change and both answers while the pointer is on it', () => {
    show([suggest('old', 'new')]);
    expect(bar()).toBeNull();
    rest(change());
    expect(bar()?.getAttribute('aria-label')).toBe('Suggestion of Writer');
    expect(bar()?.textContent).toBe('✓ Accept✕ RejectWriter');
    rest(view.contentDOM);
    expect(bar()).toBeNull();
  });

  it('shows nothing when the pointer only crosses the change, and stays while it moves to the bar', () => {
    show([suggest('old', 'new')]);
    pointer('pointerover', change());
    jest.advanceTimersByTime(BAR_OPEN_DELAY_MS / 2);
    rest(view.contentDOM);
    expect(bar()).toBeNull();

    rest(change());
    pointer('pointerover', view.contentDOM);
    jest.advanceTimersByTime(BAR_CLOSE_DELAY_MS / 2);
    const shown = bar();
    if (shown === null) throw new Error('the bar closed too early');
    rest(shown);
    expect(bar()).toBe(shown);
    pointer('pointerleave', view.dom);
    jest.advanceTimersByTime(BAR_CLOSE_DELAY_MS);
    expect(bar()).toBeNull();
  });

  it('opens from the added words too, and answers without taking the focus from elsewhere', () => {
    const elsewhere = document.createElement('input');
    document.body.append(elsewhere);
    elsewhere.focus();
    show([{ ...suggest('', ' More.'), from: 3, to: 3 }]);
    const added = view.dom.querySelector('.cm-suggestion-added');
    if (added === null) throw new Error('no added words');
    rest(added);
    bar()?.querySelector<HTMLButtonElement>('[data-testid="suggestion-inline-accept"]')?.click();
    expect(decided).toEqual([['s1', 'accept']]);
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });

  it('opens with a tap and closes with a tap elsewhere', () => {
    show([suggest('old', 'new')]);
    pointer('pointerover', change(), 'touch');
    jest.advanceTimersByTime(BAR_OPEN_DELAY_MS);
    expect(bar()).toBeNull();
    pointer('pointerdown', change(), 'touch');
    expect(bar()).not.toBeNull();
    pointer('pointerdown', document.body, 'touch');
    expect(bar()).toBeNull();
  });

  it('closes with Escape wherever the focus is, until the pointer comes back', () => {
    show([suggest('old', 'new')]);
    rest(change());
    press('Escape');
    expect(bar()).toBeNull();
    rest(view.contentDOM);
    rest(change());
    expect(bar()).not.toBeNull();
  });
});

describe('the bar and the keyboard', () => {
  it('shows while the cursor is on the change and the editor has the focus', () => {
    show([suggest('old', 'new')]);
    view.dispatch({ selection: { anchor: 5 } });
    expect(bar()).toBeNull();
    moveCursor(5);
    expect(bar()).not.toBeNull();
    view.contentDOM.blur();
    jest.runOnlyPendingTimers();
    expect(bar()).toBeNull();
    moveCursor(12);
    expect(bar()).toBeNull();
  });

  it('takes the focus on the shortcut, and Escape gives it back to the text', () => {
    show([suggest('old', 'new')]);
    moveCursor(12);
    expect(answerSuggestionCommand(view)).toBe(false);
    moveCursor(5);
    press('Escape');
    expect(bar()).toBeNull();
    expect(answerSuggestionCommand(view)).toBe(true);
    expect(document.activeElement?.textContent).toBe('✓ Accept');
    jest.runOnlyPendingTimers();
    press('Escape');
    expect(bar()).toBeNull();
    expect(document.activeElement).toBe(view.contentDOM);
  });

  it('keeps the button someone is on while the text around it changes or the pointer moves', () => {
    show([suggest('old', 'new'), suggest('another', 'a second', { id: 's2' })]);
    moveCursor(5);
    answerSuggestionCommand(view);
    const focused = document.activeElement;
    view.dispatch({ changes: { from: 0, insert: 'Hello. ' } });
    show([suggest('old', 'new', { from: 11, to: 14 })]);
    rest(view.contentDOM);
    expect(document.activeElement).toBe(focused);
    expect(bar()?.contains(focused)).toBe(true);
  });

  it('gives the focus back to the text when the change goes away', () => {
    show([suggest('old', 'new')]);
    moveCursor(5);
    answerSuggestionCommand(view);
    show([]);
    jest.runOnlyPendingTimers();
    expect(document.activeElement).toBe(view.contentDOM);
  });
});

describe('what the bar offers', () => {
  it('only says who suggests the change to someone who may not decide', () => {
    show([suggest('old', 'new')], false);
    moveCursor(5);
    expect(bar()?.textContent).toBe('Writer');
    expect(answerSuggestionCommand(view)).toBe(false);
  });

  it('waits while the change is being accepted', () => {
    show([suggest('old', 'new', { state: 'accepting' })]);
    moveCursor(5);
    expect(bar()?.querySelectorAll('button')).toHaveLength(2);
    expect(answers()).toEqual([]);
  });

  it('offers only to reject an outdated change', () => {
    show([suggest('old', 'new', { state: 'outdated' })]);
    moveCursor(5);
    expect(answers()).toEqual(['✕ Reject']);
    bar()?.querySelector('button')?.click();
    expect(decided).toEqual([['s1', 'reject']]);
  });

  it('hides the new text of a long change and shows it again, keeping the focus on the button', () => {
    show([suggest('old', '1\n2\n3\n4')]);
    moveCursor(5);
    const hide = button('Hide the suggested text');
    hide.focus();
    hide.click();
    expect(texts('cm-suggestion-text')).toEqual([]);
    expect(texts('cm-suggestion-size')).toEqual(['Replaces 1 line with 4']);
    expect(document.activeElement).toBe(button('Show the suggested text'));
    expect(button('Show the old text beside the new one').hidden).toBe(true);
    button('Show the suggested text').click();
    expect(texts('cm-suggestion-text')).toEqual(['1\n2\n3\n4']);
  });

  it('shows the old text of a long change beside the new one', () => {
    show([suggest('old', '1\n2\n3\n4')]);
    const block = view.dom.querySelector('.cm-suggestion-block');
    if (block === null) throw new Error('no block is drawn');
    rest(block);
    button('Show the old text beside the new one').click();
    expect(texts('cm-suggestion-column')).toEqual(['old', '1\n2\n3\n4']);
    expect(button('Show the old text beside the new one').getAttribute('aria-pressed')).toBe('true');
    button('Accept suggestion of Writer').click();
    expect(decided).toEqual([['s1', 'accept']]);
  });

  it('takes the change that starts at the cursor where two touch', () => {
    show([suggest('The ', 'A '), suggest('old', 'new', { id: 's2', author: 'Second' })]);
    moveCursor(4);
    expect(bar()?.textContent).toContain('Second');
  });
});
