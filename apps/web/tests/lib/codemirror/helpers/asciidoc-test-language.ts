import { EditorSelection, EditorState, type Extension } from '@codemirror/state';
import { LRLanguage, LanguageSupport, ensureSyntaxTree } from '@codemirror/language';
import { getParser } from './tokenize';

/** The AsciiDoc language, built from the grammar source, for states and views in tests. */
export const asciidocTestLanguage: LanguageSupport = new LanguageSupport(LRLanguage.define({ name: 'asciidoc', parser: getParser() }));

/**
 * An editor state holding `source` with its syntax tree fully parsed. A `‸` in `source` marks the cursor; two mark a
 * selection from the first to the second.
 */
export function asciidocState(source: string, extensions: Extension = []): EditorState {
  const marks = [...source.matchAll(/‸/g)].map((match) => match.index);
  const text = source.replaceAll('‸', '');
  const [anchor = 0, head = anchor] = marks.map((index, order) => index - order);
  const state = EditorState.create({
    doc: text,
    selection: EditorSelection.single(anchor, head),
    extensions: [asciidocTestLanguage, extensions],
  });
  ensureSyntaxTree(state, text.length, 5000);
  return state;
}
