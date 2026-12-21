import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { setSuggestionsEffect, suggestionDecorations, type EditorSuggestion } from '@/lib/codemirror/suggestion-decorations';
import type { SuggestionDecision } from '@/lib/codemirror/suggestion-widgets';
import * as wordDiff from '@/lib/git/word-diff';

const RLO = String.fromCodePoint(0x20_2E);
const ZWSP = String.fromCodePoint(0x20_0B);

let view: EditorView;
let decided: [string, SuggestionDecision][];

/** Notes a decision made in the editor. */
function decide(id: string, decision: SuggestionDecision): void {
  decided.push([id, decision]);
}

/** Stands where the observer's callback goes. */
function unset(): void {}

/** Opens an editor on a text with the suggestion layer. */
function open(doc: string): void {
  decided = [];
  const extension = suggestionDecorations(() => decide);
  view = new EditorView({ state: EditorState.create({ doc, extensions: [extension] }), parent: document.body });
}

/** A suggestion that replaces `before`, found in the document, with `after`. */
function suggest(before: string, after: string, more: Partial<EditorSuggestion> = {}): EditorSuggestion {
  const from = view.state.doc.toString().indexOf(before);
  return { id: 's1', version: 'v1', from, to: from + before.length, change: { before, after }, author: 'Writer', state: 'open', ...more };
}

/** Shows suggestions, to someone who may decide unless said otherwise. */
function show(suggestions: EditorSuggestion[], canDecide = true): void {
  view.dispatch({ effects: setSuggestionsEffect.of({ suggestions, canDecide }) });
}

/** The texts of the elements with a class. */
function texts(className: string): (string | null)[] {
  return [...view.dom.querySelectorAll(`.${className}`)].map((element) => element.textContent);
}

/** The button with an accessible name. */
function button(name: string): HTMLButtonElement {
  const found = [...view.dom.querySelectorAll('button')].find((element) => element.getAttribute('aria-label') === name);
  if (found === undefined) throw new Error(`no button “${name}”`);
  return found;
}

afterEach(() => view.destroy());

describe('a small suggestion', () => {
  it('strikes the removed words, adds the new ones beside them and offers both answers', () => {
    open('The old text stands here.');
    show([suggest('The old text', 'The new text')]);
    expect(texts('cm-suggestion-removed')).toEqual(['old']);
    expect(texts('cm-suggestion-added')).toEqual(['new']);
    button('Accept suggestion of Writer').click();
    button('Reject suggestion of Writer').click();
    expect(decided).toEqual([
      ['s1', 'accept'],
      ['s1', 'reject'],
    ]);
    expect(view.state.doc.toString()).toBe('The old text stands here.');
  });

  it('shows an insertion where it would go', () => {
    open('First. Second.');
    show([{ ...suggest('', ' More.'), from: 6, to: 6 }]);
    expect(texts('cm-suggestion-added')).toEqual([' More.']);
    expect(view.contentDOM.textContent).toContain('First. More.');
  });

  it('shows suggested markup as text', () => {
    open('old');
    show([suggest('old', '<img src=x onerror=alert(1)>')]);
    expect(view.dom.querySelector('img[src]')).toBeNull();
    expect(texts('cm-suggestion-added').join('')).toContain('onerror');
  });

  it('names invisible characters in the text it removes and in the text it adds', () => {
    open(`pay ${RLO}now, ${RLO}elsewhere`);
    show([suggest(`pay ${RLO}now`, `pay ${RLO}later`)]);
    expect(texts('invisible-char')).toEqual(['RLO']);
    show([suggest(`pay ${RLO}now`, `hold ${ZWSP}on`, { version: 'v2' })]);
    expect(texts('invisible-char').toSorted()).toEqual(['RLO', 'ZWSP']);
  });

  it('has no buttons for someone who may only read, and waiting ones while it is being accepted', () => {
    open('old');
    show([suggest('old', 'new')], false);
    expect(view.dom.querySelectorAll('button')).toHaveLength(0);
    show([suggest('old', 'new', { state: 'accepting' })]);
    expect(button('Accept suggestion of Writer').disabled).toBe(true);
    expect(button('Reject suggestion of Writer').disabled).toBe(true);
  });
});

describe('a suggestion whose text changed', () => {
  it('turns outdated while its own text is edited and fits again once the edit is taken back', () => {
    open('Some old text here.');
    show([suggest('old text', 'new text')]);
    view.dispatch({ changes: { from: 7, insert: 'X' } });
    expect(texts('cm-suggestion-note')).toEqual(['Outdated suggestion']);
    expect(texts('cm-suggestion-added')).toEqual([]);
    expect(texts('cm-suggestion-outdated')).toEqual(['olXd text']);
    expect(() => button('Accept suggestion of Writer')).toThrow('no button');
    view.dispatch({ changes: { from: 7, to: 8 } });
    expect(texts('cm-suggestion-added')).toEqual(['new']);
  });

  it('shows what the server calls outdated as outdated, even though the text is there', () => {
    open('old');
    show([suggest('old', 'new', { state: 'outdated' })]);
    expect(texts('cm-suggestion-note')).toEqual(['Outdated suggestion']);
    button('Reject suggestion of Writer').click();
    expect(decided).toEqual([['s1', 'reject']]);
  });

  it('leaves out a place the document no longer has', () => {
    open('ab');
    show([{ ...suggest('ab', 'x'), from: 5, to: 9 }]);
    expect(view.contentDOM.textContent).toBe('ab');
  });
});

describe('typing', () => {
  it('moves suggestions along, text typed at an edge staying outside, without comparing anything again', () => {
    open('The old text.');
    show([suggest('old', 'new')]);
    const compare = jest.spyOn(wordDiff, 'diffWords');
    const accept = button('Accept suggestion of Writer');
    view.dispatch({ changes: { from: 0, insert: 'Hello. ' } });
    view.dispatch({ changes: { from: 11, insert: 'very ' } });
    expect(texts('cm-suggestion-removed')).toEqual(['old']);
    expect(compare).not.toHaveBeenCalled();
    expect(button('Accept suggestion of Writer')).toBe(accept);
    compare.mockRestore();
  });

  it('keeps the comparison of a version that arrives again', () => {
    open('The old text.');
    show([suggest('old', 'new')]);
    const compare = jest.spyOn(wordDiff, 'diffWords');
    show([suggest('old', 'new')]);
    expect(compare).not.toHaveBeenCalled();
    show([suggest('old', 'newer', { version: 'v2' })]);
    expect(texts('cm-suggestion-added')).toEqual(['newer']);
    compare.mockRestore();
  });
});

describe('a long suggestion', () => {
  const OLD = 'one\ntwo\nthree\nfour';
  const NEW = 'one\n2\nthree\nfour\nfive';

  it('marks the lines and shows the new text below them with its size', () => {
    open(`Before\n${OLD}\nAfter`);
    show([suggest(OLD, NEW)]);
    expect(texts('cm-suggestion-removed-lines').join('|')).toBe('one|two|three|four');
    expect(texts('cm-suggestion-size')).toEqual(['Replaces 4 lines with 5']);
    expect(texts('cm-suggestion-text')).toEqual([NEW]);
    expect(texts('cm-suggestion-added')).toEqual(['2', '\nfive']);
    const block = view.dom.querySelector('.cm-suggestion-block');
    expect(block?.previousElementSibling?.textContent).toBe('four');
    button('Accept suggestion of Writer').click();
    expect(decided).toEqual([['s1', 'accept']]);
  });

  it('collapses to its size and opens again', () => {
    open(OLD);
    show([suggest(OLD, NEW)]);
    button('Hide the suggested text').click();
    expect(texts('cm-suggestion-text')).toEqual([]);
    expect(texts('cm-suggestion-size')).toEqual(['Replaces 4 lines with 5']);
    button('Show the suggested text').click();
    expect(texts('cm-suggestion-text')).toEqual([NEW]);
  });

  it('shows the old text beside the new one', () => {
    open(OLD);
    show([suggest(OLD, NEW)]);
    button('Show the old text beside the new one').click();
    expect(texts('cm-suggestion-column')).toEqual([OLD, NEW]);
    expect(button('Show the old text beside the new one').getAttribute('aria-pressed')).toBe('true');
    button('Show the old text beside the new one').click();
    expect(texts('cm-suggestion-column')).toEqual([NEW]);
  });

  it('stays below a stretch that ends with a line break', () => {
    open(`${OLD}\nAfter`);
    show([suggest(`${OLD}\n`, '')]);
    expect(view.dom.querySelector('.cm-suggestion-block')?.nextElementSibling?.textContent).toBe('After');
  });

  it('compares words only once its text comes into view, and stops watching when it goes', () => {
    const observed: Element[] = [];
    const disconnect = jest.fn();
    let report: IntersectionObserverCallback = unset;
    class Observer implements IntersectionObserver {
      root = null;
      rootMargin = '';
      scrollMargin = '';
      thresholds = [];
      disconnect = disconnect;
      constructor(callback: IntersectionObserverCallback) {
        report = callback;
      }
      observe(element: Element) {
        observed.push(element);
      }
      unobserve() {}
      takeRecords() {
        return [];
      }
    }
    globalThis.IntersectionObserver = Observer;
    try {
      open(OLD);
      const compare = jest.spyOn(wordDiff, 'diffWords');
      show([suggest(OLD, NEW)]);
      const blocks = observed.filter((element) => element.className === 'cm-suggestion-text');
      expect(blocks).toHaveLength(1);
      expect(compare).not.toHaveBeenCalled();
      const entry = { isIntersecting: true, target: blocks[0] } as IntersectionObserverEntry;
      report([entry], new Observer(() => {}));
      expect(texts('cm-suggestion-added')).toEqual(['2', '\nfive']);
      show([]);
      expect(disconnect).toHaveBeenCalled();
      compare.mockRestore();
    } finally {
      Reflect.deleteProperty(globalThis, 'IntersectionObserver');
    }
  });
});
