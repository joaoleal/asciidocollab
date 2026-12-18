import type * as Y from 'yjs';
import { usualLineEnding, withUnixLineEndings, type LineEnding } from '@asciidocollab/domain';

/** The Y.Text name the CodeMirror binding uses for document content. */
const CODEMIRROR_TEXT = 'codemirror';

/** The Y.Map, next to the text, for what a document has to know about its file. */
const FILE_PROPERTIES = 'file';
const LINE_ENDING = 'lineEnding';
/** Set once the document's line breaks are `\n` alone and what the earlier editors may have done to them was looked at. */
const LINE_BREAKS_SETTLED = 'lineBreaksSettled';

/**
 * Tells whether a document's line breaks were settled by this server: put in as `\n` alone, or brought
 * to that and checked for what editors that miscounted them may have done. A document without the mark
 * was last saved by an earlier server.
 *
 * @param document - The shared document.
 * @returns Whether the mark is there.
 */
export function lineBreaksSettled(document: Y.Doc): boolean {
  return document.getMap(FILE_PROPERTIES).get(LINE_BREAKS_SETTLED) === true;
}

/**
 * Marks a document's line breaks as settled; see {@link lineBreaksSettled}. It is saved with the
 * document, so that a check that can only be made once, on the state an earlier server left, is not
 * made again on what was typed since.
 *
 * @param document - The shared document.
 */
export function markLineBreaksSettled(document: Y.Doc): void {
  if (!lineBreaksSettled(document)) document.getMap(FILE_PROPERTIES).set(LINE_BREAKS_SETTLED, true);
}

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
 * Brings a document that was saved with other line breaks to `\n` alone, which is how CodeMirror
 * counts them: with two characters for one, everything typed lands in the wrong place.
 *
 * Only the carriage returns go, one by one. The text around them stays the same text to Yjs, so
 * comments and cursors stay where they are, and edits made elsewhere in the meantime still fit in.
 *
 * @param document - The shared document.
 * @returns Whether anything had to be changed. The result must then be saved before anybody sees it,
 *   or the next load would put in the same line breaks a second time.
 */
export function settleLineEndings(document: Y.Doc): boolean {
  const text = document.getText(CODEMIRROR_TEXT);
  const content = text.toString();
  if (!content.includes('\r')) return false;
  document.transact(() => {
    rememberLineEnding(document, content);
    markLineBreaksSettled(document);
    for (let index = content.lastIndexOf('\r'); index !== -1; index = index === 0 ? -1 : content.lastIndexOf('\r', index - 1)) {
      if (content[index + 1] !== '\n') text.insert(index + 1, '\n');
      text.delete(index, 1);
    }
  });
  return true;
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
    markLineBreaksSettled(document);
  });
}
