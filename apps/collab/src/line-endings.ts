import type * as Y from 'yjs';
import { usualLineEnding, withUnixLineEndings, type LineEnding } from '@asciidocollab/domain';

/** The Y.Text name the CodeMirror binding uses for document content. */
const CODEMIRROR_TEXT = 'codemirror';

/** The Y.Map, next to the text, for what a document has to know about its file. */
const FILE_PROPERTIES = 'file';
const LINE_ENDING = 'lineEnding';

/**
 * The line ending a document's file had when its text was last taken from it.
 *
 * It is kept in the document itself, so it is saved with it and outlives the server. The file tells
 * more, namely the ending of each line, and is asked first; this is for when it has no line break left
 * to go by, as after everything was cut out of it, or is gone.
 *
 * @param document - The shared document.
 * @returns The remembered ending; `\n` when there is nothing to remember.
 */
export function rememberedLineEnding(document: Y.Doc): LineEnding {
  const ending = document.getMap(FILE_PROPERTIES).get(LINE_ENDING);
  // Every editor can write into the document, so anything may be in there.
  return ending === '\r\n' || ending === '\r' ? ending : '\n';
}

/**
 * Remembers the usual line ending of a text taken from the document's file. A text without a line
 * break says nothing about that, and changes nothing.
 *
 * @param document - The shared document.
 * @param fileText - The text with the file's own line endings.
 */
export function rememberLineEnding(document: Y.Doc, fileText: string): void {
  const ending = usualLineEnding(fileText);
  if (ending === null || ending === rememberedLineEnding(document)) return;
  document.getMap(FILE_PROPERTIES).set(LINE_ENDING, ending);
}

/**
 * Puts the text of a file into a document that has none yet.
 *
 * @param document - The empty shared document.
 * @param fileText - The file's text with its own line endings.
 */
export function seedFromFile(document: Y.Doc, fileText: string): void {
  document.transact(() => {
    document.getText(CODEMIRROR_TEXT).insert(0, withUnixLineEndings(fileText));
    rememberLineEnding(document, fileText);
  });
}
