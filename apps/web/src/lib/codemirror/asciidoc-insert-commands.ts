import type { EditorView } from '@codemirror/view';

/**
 * Inserts `snippet` at the main cursor and leaves the cursor after it.
 *
 * @param view - Editor the snippet goes into.
 * @param snippet - Text inserted verbatim.
 */
export function insertSnippet(view: EditorView, snippet: string): void {
  const { from } = view.state.selection.main;
  view.dispatch({
    changes: { from, to: from, insert: snippet },
    selection: { anchor: from + snippet.length },
  });
  view.focus();
}

/**
 * Inserts `snippet` at the main cursor and puts the cursor `cursorOffset` characters into it, where the author types
 * next.
 *
 * @param view - Editor the snippet goes into.
 * @param snippet - Text inserted verbatim.
 * @param cursorOffset - Cursor position after the insert, counted from the start of `snippet`.
 */
export function insertSnippetAt(view: EditorView, snippet: string, cursorOffset: number): void {
  const { from } = view.state.selection.main;
  view.dispatch({
    changes: { from, to: from, insert: snippet },
    selection: { anchor: from + cursorOffset },
  });
  view.focus();
}

/**
 * Inserts a source-code block (`[source,language]` and its `----` fences) with the language placeholder selected, so
 * the author types the language straight away.
 *
 * @param view - Editor the block goes into.
 */
export function insertSourceBlock(view: EditorView): void {
  const { from } = view.state.selection.main;
  const before = '[source,';
  const languagePlaceholder = 'language';
  const insert = `${before}${languagePlaceholder}]\n----\n\n----\n`;
  view.dispatch({
    changes: { from, to: from, insert },
    selection: { anchor: from + before.length, head: from + before.length + languagePlaceholder.length },
  });
  view.focus();
}

/**
 * Inserts a `.Block title` line above the cursor's line, with the title text selected for overtyping.
 *
 * @param view - Editor the caption goes into.
 */
export function insertCaption(view: EditorView): void {
  const { from } = view.state.selection.main;
  const line = view.state.doc.lineAt(from);
  const captionText = '.Block title';
  view.dispatch({
    changes: { from: line.from, to: line.from, insert: `${captionText}\n` },
    selection: { anchor: line.from + 1, head: line.from + captionText.length },
  });
  view.focus();
}

/**
 * Inserts `prefix` at the start of the cursor's line, such as a list marker.
 *
 * @param view - Editor the prefix goes into.
 * @param prefix - Text put before the line's content.
 */
export function insertLinePrefix(view: EditorView, prefix: string): void {
  const { from } = view.state.selection.main;
  const line = view.state.doc.lineAt(from);
  const changes = view.state.changes({ from: line.from, insert: prefix });
  // A cursor at the start of the line moves past the prefix, so what is typed next is the item.
  view.dispatch({ changes, selection: { anchor: changes.mapPos(view.state.selection.main.anchor, 1), head: changes.mapPos(view.state.selection.main.head, 1) } });
  view.focus();
}
