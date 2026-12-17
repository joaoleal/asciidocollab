import * as Y from 'yjs';

/** The Y.Text name the CodeMirror binding uses for document content. */
const CODEMIRROR_TEXT = 'codemirror';

/** Beyond this many edited pieces the replay below costs too much, and the answer stays `uncertain`. */
const MAX_REPLAYED_PIECES = 2000;

/** One piece of text the shared document holds, with what Yjs still knows about who wrote it. */
interface Piece {
  /** The Yjs client that wrote it; one client is one page's copy of the document. */
  readonly client: number;
  /** Where it falls in that client's own sequence of changes. */
  readonly clock: number;
  /** Its characters, or null when it was deleted and garbage collection dropped them. */
  readonly text: string | null;
  /** Whether it was deleted. */
  readonly deleted: boolean;
}

/** Moves one character typed into the wrong place to the place it was typed at. */
export interface LineBreakRepair {
  /** Where the character stands now, as an index into the shared text. */
  readonly from: number;
  /** The character. */
  readonly text: string;
  /** Where it belongs, as an index into the shared text once it is taken out. */
  readonly to: number;
}

/**
 * What the saved state of a document that still holds Windows line breaks says about the edits made to
 * it while editors counted such a line break as one character and the shared text as two.
 *
 * - `intact`: nothing typed in it can have landed in the wrong place.
 * - `repairable`: exactly one character landed in the wrong place, and where it belongs follows from
 *   the saved state alone.
 * - `uncertain`: something may have landed in the wrong place, and the saved state cannot tell where it
 *   belongs; nobody may guess.
 *
 * `firstOpened` is the text the document had before anybody edited it, when the saved state still
 * holds all of it.
 */
export type LineBreakAssessment =
  | { readonly kind: 'intact' }
  | { readonly kind: 'repairable'; readonly repair: LineBreakRepair; readonly firstOpened: string | null }
  | { readonly kind: 'uncertain'; readonly firstOpened: string | null };

function piecesOf(text: Y.Text): Piece[] {
  const pieces: Piece[] = [];
  for (let item = text._start; item !== null; item = item.right) {
    const { content } = item;
    pieces.push({
      client: item.id.client,
      clock: item.id.clock,
      text: content instanceof Y.ContentString ? content.str : null,
      deleted: item.deleted,
    });
  }
  return pieces;
}

/**
 * The text the document was opened with, from the pieces of the one client that put it in, when none of
 * it is lost.
 */
function firstOpenedText(pieces: readonly Piece[], seeder: number | undefined): string | null {
  if (seeder === undefined) return null;
  const seeded = pieces.filter((piece) => piece.client === seeder).toSorted((left, right) => left.clock - right.clock);
  if (seeded.some((piece) => piece.text === null)) return null;
  return seeded.map((piece) => piece.text).join('');
}

/** Index in `text` of the position an editor that counts a Windows line break as one character calls `position`. */
function indexForEditorPosition(text: string, position: number): number {
  let counted = 0;
  let index = 0;
  while (counted < position && index < text.length) {
    index += text.startsWith('\r\n', index) ? 2 : 1;
    counted += 1;
  }
  return index;
}

/**
 * How many Windows line breaks in `text` begin before `index`. One that `index` splits counts: an editor
 * that took it for one character meant a place after it.
 */
function windowsLineBreaksBefore(text: string, index: number): number {
  let count = 0;
  for (let at = text.indexOf('\r\n'); at !== -1 && at < index; at = text.indexOf('\r\n', at + 2)) count += 1;
  return count;
}

/**
 * Reads, from the saved state of a document whose text still holds carriage returns, what can be proven
 * about the edits made to it.
 *
 * An editor used to apply its own positions, which count a Windows line break as one character, to a
 * shared text that counts it as two. Everything typed after the first such line break landed earlier
 * than it was typed, by one character per line break before it, and the editor went on from its own
 * picture of the text, which no longer matched. Yjs keeps each client's insertions in order and what
 * was deleted, but not when something was deleted, nor in which order two clients' changes reached each
 * other, nor whether an editor was rebuilt from the shared text halfway; with garbage collection it
 * drops what deleted characters were. Only one shape is free of all that: one client after the one
 * that put the text in, nothing deleted, everything before its last character typed ahead of the first
 * Windows line break, and that last character a single one, so that typing it cannot have been split.
 * Everything else that may have gone wrong is `uncertain`.
 *
 * Carriage returns only ever came from the server, which put in the file's own text; an editor typed
 * `\n` alone. So the clients whose text holds a carriage return are the ones that put a file's text in.
 *
 * @param document - The document as it was saved, before anything changed its line breaks.
 * @returns What can be proven; see {@link LineBreakAssessment}.
 */
export function assessLineBreakDamage(document: Y.Doc): LineBreakAssessment {
  const pieces = piecesOf(document.getText(CODEMIRROR_TEXT));
  const seeders = new Set(pieces.filter((piece) => piece.text?.includes('\r')).map((piece) => piece.client));
  const [seeder] = seeders.size === 1 ? seeders : [];
  const firstOpened = firstOpenedText(pieces, seeder);
  const edits = pieces.filter((piece) => !seeders.has(piece.client));
  const deletedAny = pieces.some((piece) => piece.deleted);
  if (edits.length === 0 && !deletedAny) return { kind: 'intact' };
  const uncertain: LineBreakAssessment = { kind: 'uncertain', firstOpened };
  if (seeder === undefined || deletedAny || new Set(edits.map((piece) => piece.client)).size !== 1) return uncertain;

  if (edits.length > MAX_REPLAYED_PIECES) return uncertain;
  const inOrder = edits.toSorted((left, right) => left.clock - right.clock);
  for (const [position, edit] of inOrder.entries()) {
    // The text as it was when this piece was typed: the seeded pieces and the earlier ones of its client.
    const then = pieces.filter((piece) => piece.client === seeder || piece.clock <= edit.clock);
    const at = then.indexOf(edit);
    const textBefore = then.filter((piece) => piece !== edit).map((piece) => piece.text ?? '').join('');
    const index = then.slice(0, at).reduce((length, piece) => length + (piece.text?.length ?? 0), 0);
    if (windowsLineBreaksBefore(textBefore, index) === 0) continue;
    const isLast = position === inOrder.length - 1;
    if (!isLast || edit.text?.length !== 1) return uncertain;
    // The editor called the place `index`, counting each Windows line break as one character.
    return { kind: 'repairable', repair: { from: index, text: edit.text, to: indexForEditorPosition(textBefore, index) }, firstOpened };
  }
  return { kind: 'intact' };
}

/**
 * Moves the character of a {@link LineBreakRepair} to where it was typed.
 *
 * @param document - The document the repair was read from, unchanged since.
 * @param repair - What to move where.
 */
export function applyLineBreakRepair(document: Y.Doc, repair: LineBreakRepair): void {
  const text = document.getText(CODEMIRROR_TEXT);
  document.transact(() => {
    text.delete(repair.from, repair.text.length);
    text.insert(repair.to, repair.text);
  });
}
