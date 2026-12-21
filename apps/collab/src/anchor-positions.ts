import * as Y from 'yjs';
import { unpackRelativePositionPair } from '@asciidocollab/shared';

/** The Y.Text name the editor binding and persistence use for document content. */
export const CODEMIRROR_TEXT = 'codemirror';

/** Whether a position is in the document's text: by a character of it, or by its name when at its very end. */
function inText(position: Y.RelativePosition): boolean {
  return position.type === null && (position.tname === null || position.tname === CODEMIRROR_TEXT);
}

/**
 * Finds the offsets a stored anchor names in a live document. The bytes may come from any client, and Yjs
 * creates whatever part of the document a position names, for good; so a position that names anything but
 * the text is refused before it is resolved.
 *
 * @param packed - The packed pair of relative positions.
 * @param ydoc - The live document.
 * @returns The offsets in order, or null when the bytes are malformed or either end no longer resolves.
 */
export function resolveAnchorRange(packed: Uint8Array, ydoc: Y.Doc): { from: number; to: number } | null {
  const unpacked = unpackRelativePositionPair(packed);
  if (unpacked === null) return null;
  let positions: Y.RelativePosition[];
  try {
    positions = [unpacked.start, unpacked.end].map((bytes) => Y.decodeRelativePosition(bytes));
  } catch {
    return null;
  }
  if (!positions.every((position) => inText(position))) return null;
  const text = ydoc.getText(CODEMIRROR_TEXT);
  const [start, end] = positions.map((position) => Y.createAbsolutePositionFromRelativePosition(position, ydoc));
  if (start === null || end === null || start.type !== text || end.type !== text) return null;
  return { from: Math.min(start.index, end.index), to: Math.max(start.index, end.index) };
}

/**
 * Finds the offset one relative position names, under the same rule as {@link resolveAnchorRange}.
 *
 * @param position - The position, possibly made up by a client.
 * @param ydoc - The live document.
 * @returns The offset, or null when it is not in the text.
 */
export function offsetOfPosition(position: Y.RelativePosition, ydoc: Y.Doc): number | null {
  if (!inText(position)) return null;
  const found = Y.createAbsolutePositionFromRelativePosition(position, ydoc);
  return found?.type === ydoc.getText(CODEMIRROR_TEXT) ? found.index : null;
}
