import type { TextEdit } from './carry-over';

/** A piece of the text after the first list of edits: a stretch of the original text, or inserted text. */
type Piece = { readonly kind: 'original'; readonly from: number; readonly to: number } | { readonly kind: 'inserted'; readonly text: string };

/**
 * Lays out the text after `edits` as pieces of the original and inserted strings. The last piece is the
 * original text's unbounded tail, so the original's length is never needed.
 *
 * @param edits - Ordered, non-overlapping edits on the original text.
 * @returns The pieces in order.
 */
function piecesAfter(edits: readonly TextEdit[]): Piece[] {
  const pieces: Piece[] = [];
  let at = 0;
  for (const edit of edits) {
    if (edit.from > at) pieces.push({ kind: 'original', from: at, to: edit.from });
    if (edit.insert !== '') pieces.push({ kind: 'inserted', text: edit.insert });
    at = edit.to;
  }
  pieces.push({ kind: 'original', from: at, to: Number.POSITIVE_INFINITY });
  return pieces;
}

/**
 * Length of a piece in the text it is part of.
 *
 * @param piece - A piece.
 * @returns Its length; the tail's is infinite.
 */
function lengthOf(piece: Piece): number {
  return piece.kind === 'original' ? piece.to - piece.from : piece.text.length;
}

/**
 * The part of a piece between two offsets inside it.
 *
 * @param piece - A piece.
 * @param start - Offset inside the piece where the part starts.
 * @param end - Offset inside the piece where it ends.
 * @returns The part, or null when it is empty.
 */
function slice(piece: Piece, start: number, end: number): Piece | null {
  if (end <= start) return null;
  if (piece.kind === 'original') return { kind: 'original', from: piece.from + start, to: Math.min(piece.to, piece.from + end) };
  return { kind: 'inserted', text: piece.text.slice(start, end) };
}

/**
 * Applies a second list of edits to the pieces of the first one's result.
 *
 * @param pieces - The text after the first list, as pieces.
 * @param edits - Ordered, non-overlapping edits in that text's coordinates.
 * @returns The pieces of the text after both lists.
 */
function applyToPieces(pieces: readonly Piece[], edits: readonly TextEdit[]): Piece[] {
  const result: Piece[] = [];
  let pieceStart = 0;
  let index = 0;
  let consumed = 0;
  /** Copies the text up to `until` (an offset in the intermediate text) into the result. */
  const keepUntil = (until: number): void => {
    while (index < pieces.length && pieceStart + lengthOf(pieces[index]) <= until) {
      const kept = slice(pieces[index], consumed, lengthOf(pieces[index]));
      if (kept !== null) result.push(kept);
      pieceStart += lengthOf(pieces[index]);
      index += 1;
      consumed = 0;
    }
    if (index < pieces.length) {
      const kept = slice(pieces[index], consumed, until - pieceStart);
      if (kept !== null) result.push(kept);
      consumed = Math.max(consumed, until - pieceStart);
    }
  };
  /** Skips the text up to `until` without copying it. */
  const dropUntil = (until: number): void => {
    while (index < pieces.length && pieceStart + lengthOf(pieces[index]) <= until) {
      pieceStart += lengthOf(pieces[index]);
      index += 1;
      consumed = 0;
    }
    if (index < pieces.length) consumed = Math.max(consumed, until - pieceStart);
  };
  for (const edit of edits) {
    keepUntil(edit.from);
    if (edit.insert !== '') result.push({ kind: 'inserted', text: edit.insert });
    dropUntil(edit.to);
  }
  keepUntil(Number.POSITIVE_INFINITY);
  return result;
}

/**
 * Turns two lists of edits made one after the other into one list on the original text, so changes typed
 * within a second can be journaled as one revision. Only the edits are needed, never the text.
 *
 * @param first - Ordered, non-overlapping edits on the original text.
 * @param second - Ordered, non-overlapping edits on the text after `first`.
 * @returns Ordered, non-overlapping edits on the original text with the same result as both lists in turn.
 */
export function composeEdits(first: readonly TextEdit[], second: readonly TextEdit[]): TextEdit[] {
  const pieces = applyToPieces(piecesAfter(first), second);
  const composed: TextEdit[] = [];
  let originalAt = 0;
  let pending = '';
  for (const piece of pieces) {
    if (piece.kind === 'inserted') {
      pending += piece.text;
      continue;
    }
    if (piece.from > originalAt || pending !== '') composed.push({ from: originalAt, to: piece.from, insert: pending });
    originalAt = piece.to;
    pending = '';
  }
  return composed;
}
