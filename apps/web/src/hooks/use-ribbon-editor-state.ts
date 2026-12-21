'use client';
import { useCallback, useRef, useSyncExternalStore } from 'react';
import { EditorView } from '@codemirror/view';
import { StateEffect, type EditorState } from '@codemirror/state';
import { syntaxTree, syntaxTreeAvailable } from '@codemirror/language';
import { tableContextField, tableSource, type TableContext } from '@/lib/codemirror/asciidoc-table-context';
import { headingLevelAt } from '@/lib/codemirror/asciidoc-heading-toggle';
import { activeInlineFormats, type InlineFormat } from '@/lib/codemirror/asciidoc-inline-format';

/** What the ribbon shows about the cursor: the table it is in, its line's heading level, and the styles around it. */
export interface RibbonEditorState {
  /** The table under the cursor, or `null` outside a table. */
  tableContext: TableContext | null;
  /** The text of that table, whose cell specs decide which table actions are available; `null` outside a table. */
  tableText: string | null;
  /** `=` markers of the cursor line's heading; 0 when it is not one. */
  headingLevel: number;
  /** The inline styles the selection lies inside, sorted. */
  activeFormats: readonly InlineFormat[];
}

const EMPTY: RibbonEditorState = { tableContext: null, tableText: null, headingLevel: 0, activeFormats: [] };

/**
 * The ribbon's view of one editor state, computed from a single parse of the cursor line.
 *
 * It runs on every transaction, so it never parses the document itself: until the background parse reaches the
 * cursor line it reports no heading and no style, and the update that brings the tree reads them again.
 *
 * @param state - Editor state read.
 * @returns The table context and text (`null` when the table field is not installed), heading level and active styles.
 */
export function ribbonEditorState(state: EditorState): RibbonEditorState {
  const tableContext = state.field(tableContextField, false) ?? null;
  const tableText = tableContext === null ? null : tableSource(state, tableContext);
  if (!syntaxTreeAvailable(state, state.doc.lineAt(state.selection.main.head).to)) return { ...EMPTY, tableContext, tableText };
  return {
    tableContext,
    tableText,
    headingLevel: headingLevelAt(state),
    activeFormats: [...activeInlineFormats(state)].toSorted(),
  };
}

function sameTable(a: TableContext | null, b: TableContext | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.tableFrom === b.tableFrom &&
    a.tableTo === b.tableTo &&
    a.cursorRowIndex === b.cursorRowIndex &&
    a.cursorColumnIndex === b.cursorColumnIndex &&
    a.rowCount === b.rowCount &&
    a.columnCount === b.columnCount &&
    a.hasColSpec === b.hasColSpec &&
    a.colsLine?.from === b.colsLine?.from &&
    a.colsLine?.to === b.colsLine?.to &&
    a.isInHeader === b.isInHeader &&
    a.hasHeader === b.hasHeader
  );
}

function sameState(a: RibbonEditorState, b: RibbonEditorState): boolean {
  return (
    a.headingLevel === b.headingLevel &&
    a.activeFormats.join(',') === b.activeFormats.join(',') &&
    sameTable(a.tableContext, b.tableContext) &&
    // An edit that keeps the table's length and shape can still change a cell span, and with it an action's reason.
    a.tableText === b.tableText
  );
}

// One update listener per view, installed the first time anything subscribes (`appendConfig` cannot be undone), and
// the subscribers it notifies. Every reader shares it, so a second reader of the same view is notified too.
const subscribersByView = new WeakMap<EditorView, Set<() => void>>();

function subscribeTo(view: EditorView, onChange: () => void): () => void {
  let subscribers = subscribersByView.get(view);
  if (subscribers === undefined) {
    const created = new Set<() => void>();
    subscribers = created;
    subscribersByView.set(view, created);
    view.dispatch({
      effects: StateEffect.appendConfig.of(
        EditorView.updateListener.of((update) => {
          // The tree counts too: a parse that finishes after its time budget changes what the cursor is in.
          if (!update.selectionSet && !update.docChanged && syntaxTree(update.startState) === syntaxTree(update.state)) return;
          for (const subscriber of created) subscriber();
        }),
      ),
    });
  }
  subscribers.add(onChange);
  const own = subscribers;
  return () => {
    own.delete(onChange);
  };
}

/**
 * Follows `view` and returns what the ribbon shows about its cursor, rendering again only when that changes.
 *
 * @param view - Editor followed, or `null` while there is none.
 * @returns The current table context, heading level and active styles; empty without a view.
 */
export function useRibbonEditorState(view: EditorView | null): RibbonEditorState {
  const last = useRef<RibbonEditorState>(EMPTY);
  const subscribe = useCallback(
    (onChange: () => void) => (view === null ? () => {} : subscribeTo(view, onChange)),
    [view],
  );
  const snapshot = useCallback(() => {
    const next = view === null ? EMPTY : ribbonEditorState(view.state);
    if (!sameState(last.current, next)) last.current = next;
    return last.current;
  }, [view]);
  return useSyncExternalStore(subscribe, snapshot, () => EMPTY);
}
