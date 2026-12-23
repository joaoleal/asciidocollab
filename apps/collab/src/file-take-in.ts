import type { LocalTransactionOrigin } from '@hocuspocus/server';
import type * as Y from 'yjs';
import { carryOver, findLineEdits, withUnixLineEndings, type TextEdit } from '@asciidocollab/domain';
import { rememberFileBytes, syncedText } from './file-digest.js';
import { rememberLineEnding } from './line-endings.js';

/** The name of the shared text in a room's document. */
const CODEMIRROR_TEXT = 'codemirror';

/**
 * How a file that moved on came into its document: by carrying its change over onto what the document
 * holds, or, when what both started from is lost, by keeping the lines of both.
 */
export type FileTakeIn = 'carried-over' | 'kept-both';

/**
 * Edits that give a text every line of another that it lacks, beside its own: each line the other has
 * instead of some of its own goes just behind them. Nothing is removed, so neither text loses a line.
 *
 * @param live - The text to add to.
 * @param other - The text whose lines are added.
 * @returns The edits to make in `live`, last one first, so that each can be applied as it is.
 */
export function keepBoth(live: string, other: string): TextEdit[] {
  return findLineEdits(live, other)
    .filter(({ insert }) => insert !== '')
    .map(({ from, to, insert }) => {
      const runsOn = to > from && to === live.length && !live.endsWith('\n');
      return { from: to, to, insert: runsOn ? `\n${insert}` : insert };
    })
    .toReversed();
}

/**
 * Takes a file that was changed some other way into its document, which may have changed as well, and
 * has the document remember the file's bytes. Nothing either holds is lost: with the text both started
 * from known, the file's change is carried over onto the document's (see `carryOver`); without it, the
 * lines of both are kept, to be tidied up by a person.
 *
 * @param document - The shared document.
 * @param inFile - What the file holds now.
 * @param origin - The origin of the change, when it is not made inside the caller's own transaction.
 * @returns How the file came in.
 */
export function takeInFile(document: Y.Doc, inFile: Buffer, origin?: LocalTransactionOrigin): FileTakeIn {
  const text = document.getText(CODEMIRROR_TEXT);
  const live = text.toString();
  const fileText = inFile.toString('utf8');
  const target = withUnixLineEndings(fileText);
  const base = syncedText(document);
  const edits = base === null ? keepBoth(live, target) : carryOver(base, target, live);
  document.transact(() => {
    for (const { from, to, insert } of edits) {
      if (to > from) text.delete(from, to - from);
      if (insert !== '') text.insert(from, insert);
    }
    rememberLineEnding(document, fileText);
    rememberFileBytes(document, inFile);
  }, origin);
  return base === null ? 'kept-both' : 'carried-over';
}
