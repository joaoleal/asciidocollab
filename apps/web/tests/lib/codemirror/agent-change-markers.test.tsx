import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import {
  agentChangeMarkers,
  agentChangeTooltipAt,
  setAgentChangesEffect,
  AGENT_CHANGE_CLASS,
  type PlacedAgentChange,
} from '@/lib/codemirror/agent-change-markers';

const RLO = String.fromCodePoint(0x20_2E);
const EARLY = '2026-12-20T09:00:00.000Z';
const LATE = '2026-12-20T10:00:00.000Z';

let view: EditorView;

/** Opens an editor on a text with the marker layer. */
function open(doc: string): void {
  view = new EditorView({ state: EditorState.create({ doc, extensions: [agentChangeMarkers()] }), parent: document.body });
}

/** A change of Writer, made for Ana, at a stretch of the text. */
function change(from: number, to: number, more: Partial<PlacedAgentChange> = {}): PlacedAgentChange {
  return { id: `c${from}-${to}`, from, to, agentName: 'Writer', actsFor: 'Ana', appliedAt: LATE, ...more };
}

/** Shows changes in the open editor. */
function show(...changes: PlacedAgentChange[]): void {
  view.dispatch({ effects: setAgentChangesEffect.of(changes) });
}

/** The marked stretches of text. */
function marked(): (string | null)[] {
  return [...view.dom.querySelectorAll(`.${AGENT_CHANGE_CLASS}`)].map((element) => element.textContent);
}

/** The accessible names of the marks. */
function names(): (string | null)[] {
  return [...view.dom.querySelectorAll('[role="img"]')].map((element) => element.getAttribute('aria-label'));
}

/** What pointing at a place says, one entry per line. */
function hover(position: number, side: -1 | 1 = 1): (string | null)[] | null {
  const tooltip = agentChangeTooltipAt(view, position, side);
  if (tooltip === null) return null;
  return [...tooltip.create(view).dom.children].map((element) => element.textContent);
}

afterEach(() => view.destroy());

describe('text an agent changed', () => {
  it('is marked, and its mark names the agent, the user and the time', () => {
    open('One two three.');
    show(change(4, 7));
    expect(marked()).toEqual(['two']);
    expect(names()).toEqual([`Changed by Writer for Ana, ${new Date(LATE).toLocaleString()}`]);
  });

  it('says who changed it when pointed at, and nothing beside it', () => {
    open('One two three.');
    show(change(4, 7));
    expect(hover(5)).toEqual([`Changed by Writer for Ana, ${new Date(LATE).toLocaleString()}`]);
    expect(hover(4, 1)).not.toBeNull();
    expect(hover(4, -1)).toBeNull();
    expect(hover(7, -1)).not.toBeNull();
    expect(hover(7, 1)).toBeNull();
    expect(hover(12)).toBeNull();
  });

  it('keeps its mark on the same text while people type around it', () => {
    open('One two three.');
    show(change(4, 7));
    view.dispatch({ changes: { from: 0, insert: 'Zero ' } });
    view.dispatch({ changes: { from: 12, insert: '!' } });
    view.dispatch({ changes: { from: 9, insert: '?' } });
    expect(view.state.doc.toString()).toBe('Zero One ?two! three.');
    expect(marked()).toEqual(['two']);
  });

  it('does not claim what people type right before or behind it', () => {
    open('One two three.');
    show(change(4, 7));
    view.dispatch({ changes: { from: 7, insert: '!' } });
    view.dispatch({ changes: { from: 4, insert: '?' } });
    expect(view.state.doc.toString()).toBe('One ?two! three.');
    expect(hover(4, 1)).toBeNull();
    expect(hover(5, 1)).not.toBeNull();
    expect(hover(8, 1)).toBeNull();
  });

  it('keeps standing at its point when somebody writes there', () => {
    open('One three.');
    show(change(4, 4));
    view.dispatch({ changes: { from: 4, insert: 'two ' } });
    expect(hover(4)).toHaveLength(1);
    expect(hover(8)).toBeNull();
  });

  it('stands at a point once a person wrote over it and the text around it', () => {
    open('One two three.');
    show(change(4, 7));
    view.dispatch({ changes: { from: 2, to: 9, insert: 'yy' } });
    expect(hover(4)).toHaveLength(1);
    expect(hover(3)).toBeNull();
  });

  it('is marked as far as the longest change that starts at one place', () => {
    open('One two three.');
    show(change(4, 5, { id: 'late' }), change(4, 7, { id: 'early' }));
    expect(marked()).toEqual(['two']);
  });

  it('is marked at a point when the change removed text', () => {
    open('One three.');
    show(change(4, 4));
    expect(marked()).toEqual([]);
    expect(names()).toHaveLength(1);
    expect(hover(4, -1)).toHaveLength(1);
    expect(hover(4, 1)).toHaveLength(1);
  });

  it('carries one mark for several changes at one place, the latest first', () => {
    open('One two three.');
    show(change(4, 7, { id: 'late' }), change(4, 7, { id: 'early', agentName: 'Editor', appliedAt: EARLY }));
    expect(names()).toEqual([`Changed by Writer for Ana, ${new Date(LATE).toLocaleString()}, and 1 earlier change`]);
    expect(hover(5)).toEqual([
      `Changed by Writer for Ana, ${new Date(LATE).toLocaleString()}`,
      `Changed by Editor for Ana, ${new Date(EARLY).toLocaleString()}`,
    ]);
  });

  it('lists the five latest changes of a place and counts the others', () => {
    open('One two three.');
    show(...Array.from({ length: 8 }, (_, index) => change(4, 7, { id: `c${index}` })));
    expect(hover(5)).toHaveLength(6);
    expect(hover(5)?.at(-1)).toBe('and 3 earlier changes');
  });

  it('leaves the text and the positions in it as they are', () => {
    open('One two three.');
    show(change(4, 7));
    expect(view.state.doc.toString()).toBe('One two three.');
  });

  it('shows an agent name with a hidden character by that character’s name', () => {
    open('One two three.');
    show(change(4, 7, { agentName: `Wri${RLO}ter` }));
    expect(hover(5)?.[0]).toContain('RLO');
    expect(hover(5)?.[0]).not.toContain(RLO);
    expect(names()[0]).not.toContain(RLO);
  });

  it('leaves out the user when the account is gone', () => {
    open('One two three.');
    show(change(4, 7, { actsFor: '' }));
    expect(names()).toEqual([`Changed by Writer, ${new Date(LATE).toLocaleString()}`]);
  });

  it('drops a change that lies past the end of the text, and every mark when there is none', () => {
    open('Short.');
    show(change(2, 40), change(0, 5));
    expect(marked()).toEqual(['Short']);
    show();
    expect(marked()).toEqual([]);
    expect(names()).toEqual([]);
  });
});
