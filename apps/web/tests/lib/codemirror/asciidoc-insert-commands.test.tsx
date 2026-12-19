import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import {
  insertCaption,
  insertLinePrefix,
  insertSnippet,
  insertSnippetAt,
  insertSourceBlock,
} from '@/lib/codemirror/asciidoc-insert-commands';

/** A mounted editor holding `doc`, with the cursor (or selection) given by `anchor`/`head`. */
function editor(doc: string, anchor = 0, head = anchor): EditorView {
  return new EditorView({
    state: EditorState.create({ doc, selection: EditorSelection.single(anchor, head) }),
    parent: document.body,
  });
}

function selected(view: EditorView): string {
  const { from, to } = view.state.selection.main;
  return view.state.sliceDoc(from, to);
}

describe('the insert commands', () => {
  test('insertSnippet puts the text at the cursor and the cursor after it', () => {
    const view = editor('ab', 1);
    insertSnippet(view, 'image::path[alt]');
    expect(view.state.doc.toString()).toBe('aimage::path[alt]b');
    expect(view.state.selection.main.head).toBe(17);
  });

  test('insertSnippetAt leaves the cursor where the author types next', () => {
    const view = editor('');
    insertSnippetAt(view, '|===\n|\n|===\n', '|===\n|'.length);
    expect(view.state.doc.toString()).toBe('|===\n|\n|===\n');
    expect(view.state.selection.main.head).toBe(6);
  });

  test('insertSourceBlock writes the declaration and fences with the language selected', () => {
    const view = editor('');
    insertSourceBlock(view);
    expect(view.state.doc.toString()).toBe('[source,language]\n----\n\n----\n');
    expect(selected(view)).toBe('language');
  });

  test('insertCaption adds a title line above the cursor line with the title selected', () => {
    const view = editor('first\nsecond', 8);
    insertCaption(view);
    expect(view.state.doc.toString()).toBe('first\n.Block title\nsecond');
    expect(selected(view)).toBe('Block title');
  });

  test('insertLinePrefix prefixes the cursor line wherever the cursor is on it', () => {
    const view = editor('one\ntwo', 6);
    insertLinePrefix(view, '* [ ] ');
    expect(view.state.doc.toString()).toBe('one\n* [ ] two');
  });

  test('insertLinePrefix leaves a cursor at the start of the line after the prefix', () => {
    const view = editor('one\n', 4);
    insertLinePrefix(view, '. ');
    expect(view.state.doc.toString()).toBe('one\n. ');
    expect(view.state.selection.main.head).toBe(6);
  });

  test('every command hands focus back to the editor', () => {
    const view = editor('');
    const focus = jest.spyOn(view, 'focus');
    insertSnippet(view, 'x');
    insertSnippetAt(view, 'y', 0);
    insertSourceBlock(view);
    insertCaption(view);
    insertLinePrefix(view, '. ');
    expect(focus).toHaveBeenCalledTimes(5);
  });
});
