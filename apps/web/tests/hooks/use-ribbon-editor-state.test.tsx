import { act, renderHook } from '@testing-library/react';
import { EditorSelection, EditorState, StateEffect } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { ensureSyntaxTree, syntaxTreeAvailable } from '@codemirror/language';
import { ribbonEditorState, useRibbonEditorState } from '@/hooks/use-ribbon-editor-state';
import { tableContextField } from '@/lib/codemirror/asciidoc-table-context';
import { asciidocTestLanguage } from '../lib/codemirror/helpers/asciidoc-test-language';

// Passes through to the real function, so a test can see whether the document was parsed on demand.
jest.mock('@codemirror/language', () => {
  const actual: typeof import('@codemirror/language') = jest.requireActual('@codemirror/language');
  return { ...actual, ensureSyntaxTree: jest.fn(actual.ensureSyntaxTree) };
});

const TABLE = 'Intro *bold*\n\n|===\n| a | b\n\n| c | d\n|===\n';
const views: EditorView[] = [];

function editor(doc: string, cursor: number): EditorView {
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: EditorSelection.cursor(cursor),
      extensions: [asciidocTestLanguage, tableContextField],
    }),
    parent: document.body,
  });
  ensureSyntaxTree(view.state, doc.length, 5000);
  views.push(view);
  return view;
}

function moveTo(view: EditorView, position: number) {
  act(() => view.dispatch({ selection: EditorSelection.cursor(position) }));
}

afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
});

describe('ribbonEditorState', () => {
  test('reads the heading level, the active styles and the table context of one state', () => {
    const state = editor('== Title *bo', 10).state;
    expect(ribbonEditorState(state)).toEqual({ tableContext: null, tableText: null, headingLevel: 2, activeFormats: [] });
    const view = editor(TABLE, 0);
    moveTo(view, TABLE.indexOf('| b') + 2);
    expect(ribbonEditorState(view.state).tableContext).toMatchObject({ cursorColumnIndex: 1, isInHeader: true });
  });

  test('never parses for the cursor itself: before the parse reaches it, it reports no heading', () => {
    const doc = `${'Some *text* here.\n\n'.repeat(40_000)}== End`;
    const state = EditorState.create({ doc, selection: EditorSelection.cursor(doc.length), extensions: [asciidocTestLanguage] });
    expect(syntaxTreeAvailable(state, doc.length)).toBe(false);
    jest.mocked(ensureSyntaxTree).mockClear();
    expect(ribbonEditorState(state).headingLevel).toBe(0);
    expect(ensureSyntaxTree).not.toHaveBeenCalled();
  });

  test('reports no table when the table field is not installed', () => {
    const state = EditorState.create({ doc: TABLE, extensions: [asciidocTestLanguage] });
    expect(ribbonEditorState(state).tableContext).toBeNull();
  });
});

describe('useRibbonEditorState', () => {
  test('is empty while there is no view', () => {
    const { result } = renderHook(() => useRibbonEditorState(null));
    expect(result.current).toEqual({ tableContext: null, tableText: null, headingLevel: 0, activeFormats: [] });
  });

  test('reads the view on mount and follows selection changes', () => {
    const view = editor(TABLE, 0);
    const { result } = renderHook(() => useRibbonEditorState(view));
    expect(result.current.tableContext).toBeNull();

    moveTo(view, TABLE.indexOf('| c') + 2);
    expect(result.current.tableContext).toMatchObject({ cursorRowIndex: 0, isInHeader: false });

    moveTo(view, TABLE.indexOf('bold') + 1);
    expect(result.current).toEqual({ tableContext: null, tableText: null, headingLevel: 0, activeFormats: ['bold'] });
  });

  test('follows document changes', () => {
    const view = editor('Title', 2);
    const { result } = renderHook(() => useRibbonEditorState(view));
    act(() => view.dispatch({ changes: { from: 0, insert: '=== ' } }));
    expect(result.current.headingLevel).toBe(3);
  });

  test('follows a syntax tree that arrives without a selection or document change', () => {
    const view = new EditorView({
      state: EditorState.create({ doc: '== Title', selection: EditorSelection.cursor(4), extensions: [tableContextField] }),
      parent: document.body,
    });
    views.push(view);
    const { result } = renderHook(() => useRibbonEditorState(view));
    expect(result.current.headingLevel).toBe(0);
    act(() => view.dispatch({ effects: StateEffect.appendConfig.of(asciidocTestLanguage) }));
    expect(result.current.headingLevel).toBe(2);
  });

  test('follows an edit inside a table that keeps its length and shape, such as a changed cell span', () => {
    const view = editor(TABLE, 0);
    const { result } = renderHook(() => useRibbonEditorState(view));
    moveTo(view, TABLE.indexOf('| a') + 2);
    expect(result.current.tableText).toContain('| d');
    const cell = TABLE.indexOf('d\n|===');
    act(() => view.dispatch({ changes: { from: cell, to: cell + 1, insert: 'z' } }));
    expect(result.current.tableText).toContain('| z');
  });

  test('serves every reader of the same view, however many mount', () => {
    const view = editor(TABLE, 0);
    const first = renderHook(() => useRibbonEditorState(view));
    const second = renderHook(() => useRibbonEditorState(view));
    moveTo(view, TABLE.indexOf('| a') + 2);
    expect(first.result.current.tableContext).not.toBeNull();
    expect(second.result.current.tableContext).not.toBeNull();
  });

  test('follows a new view and goes back to empty when the view goes away', () => {
    const first = editor('== One', 3);
    const second = editor('=== Two', 4);
    const { result, rerender } = renderHook(({ view }) => useRibbonEditorState(view), {
      initialProps: { view: first as EditorView | null },
    });
    expect(result.current.headingLevel).toBe(2);
    rerender({ view: second });
    expect(result.current.headingLevel).toBe(3);
    rerender({ view: null });
    expect(result.current.headingLevel).toBe(0);
    rerender({ view: first });
    moveTo(first, 0);
    expect(result.current.headingLevel).toBe(2);
  });

  test('does not render again when an update changes nothing the ribbon shows', () => {
    const view = editor('plain text here', 1);
    let renders = 0;
    renderHook(() => {
      renders += 1;
      return useRibbonEditorState(view);
    });
    const before = renders;
    moveTo(view, 3);
    act(() => view.dispatch({ effects: StateEffect.appendConfig.of([]) }));
    expect(renders).toBe(before);
  });
});
