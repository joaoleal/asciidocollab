import { createHash } from 'node:crypto';
import * as Y from 'yjs';
import type { Hocuspocus } from '@hocuspocus/server';
import {
  ProjectId,
  YjsStateId,
  computeMatches,
  selectSpans,
  withUnixLineEndings,
  type YjsStateStore,
  type RegexEngine,
  type MatchBudget,
  type SearchQuery,
  type ReplaceSelection,
} from '@asciidocollab/domain';
import { carryOver, holdsChange, moveEdits, textVersion, type VersionedEditsOutcome, type VersionedTextEdits } from '@asciidocollab/domain';
import { rememberFileBytes } from './file-digest.js';
import { rememberLineEnding } from './line-endings.js';
import { COLLAB_TEXT_NAME } from '@asciidocollab/shared';

/**
 * In-transaction match budget for the structured apply. RE2 is linear-time, so
 * this is a generous safety bound, not a functional limit — the number of
 * confirmed selections is already small and client-bounded.
 */
const STRUCTURED_APPLY_BUDGET_MS = 1000;
const STRUCTURED_APPLY_MAX_MATCHES = 1_000_000;

/** A request to make edits in one collaborative document that were worked out on a version of its text. */
export interface ApplyEditsRequest extends VersionedTextEdits {
  /** Project that owns the document. */
  projectId: string;
  /** Yjs state identifier — identifies the document's collaboration room. */
  yjsStateId: string;
}

/** A request to replace a live document's entire content with a target string via a minimal diff. */
export interface ApplyFullContentRequest {
  /** Project that owns the document. */
  projectId: string;
  /** Yjs state identifier — identifies the document's collaboration room. */
  yjsStateId: string;
  /** The content the document should end up containing. */
  content: string;
  /**
   * The content `content` was made from. What the document holds beyond it was typed since and stays.
   * Left out, the document becomes `content` whatever it holds.
   */
  base?: string;
  /**
   * A person's save, whose file this server writes itself, byte for byte, once the document holds it.
   * Left out, the caller has written the file already, as a git landing does.
   */
  saved?: boolean;
  /**
   * With a save, the version of the text it was made against (`textVersion`): the save lands only while
   * the document is still at that version, or holds `content` already. Left out, the save replaces
   * whatever the document holds.
   */
  baseVersion?: string;
}

/** Writes of plain-text files that wait because git is at work in them. */
export interface HeldWritebacks {
  /**
   * Whether a room's text waits to be written.
   *
   * @param documentName - The room.
   * @returns True when the file lags behind the document because of git or of the database.
   */
  isHeld(documentName: string): boolean;
  /**
   * Writes the files that wait now, on behalf of the git action itself.
   *
   * @param projectId - The project they belong to.
   * @param documentName - The one room to write; every room of the project when left out.
   * @returns Once the files hold the last saved text.
   */
  writeHeld(projectId: string, documentName?: string): Promise<void>;
  /**
   * Writes the waiting files now, as after a long rename, for a reader of the files. While git is at work they go
   * on waiting.
   *
   * @param projectId - The project they belong to.
   * @returns Once the files hold the last saved text, or git holds them.
   * @throws {Error} When one of them still can not be written, so that the files are not up to date.
   */
  writeWaiting(projectId: string): Promise<void>;
  /**
   * Reads the file behind a room as it is now. A full replacement follows a write of that file, so the
   * document takes these bytes as its own and its write-back may go over them.
   *
   * @param documentName - The room.
   * @returns Its bytes, or null when the document or its file is gone.
   */
  currentFile(documentName: string): Promise<Buffer | null>;
  /**
   * Writes a save a document has just taken into its file, byte for byte, in order with the room's own
   * write-backs, or has it wait while git is at work.
   *
   * @param documentName - The room.
   * @param document - Its document, which holds the saved text.
   * @param bytes - The save, as the file is to hold it.
   * @returns Once the file holds the save, or waits for git with the text in the saved live state.
   */
  writeSaved(documentName: string, document: Y.Doc, bytes: Buffer): Promise<void>;
}

/** Knows the files behind the documents: their line endings, and whether a saved state still matches its file. */
export interface FileTexts {
  /**
   * The text a room's file will hold once the document is written to it.
   *
   * @param documentName - The room.
   * @param document - Its document, live or as it was saved.
   * @returns The document's text with the file's line endings.
   */
  fileText(documentName: string, document: Y.Doc): Promise<string>;
  /**
   * Tells whether a document's file still holds the bytes the document last took from it or wrote to it.
   * A file saved some other way since then has moved on, and its saved state must not be read as current.
   *
   * @param documentName - The room.
   * @param document - Its document, as it was saved.
   * @returns False only when the document knows the bytes and the file holds others.
   */
  matchesFile(documentName: string, document: Y.Doc): Promise<boolean>;
}

/** A request to read the live text of one collaborative document. */
export interface ReadContentRequest {
  /** Project that owns the document. */
  projectId: string;
  /** Yjs state identifier — identifies the document's collaboration room. */
  yjsStateId: string;
}

/**
 * Edits count every line break as one character, but a document saved by an earlier version, or changed
 * by some other client, may hold `\r\n` itself.
 *
 * @param live - The document's text.
 * @returns What finds the place in it that an offset into the text with `\n` line breaks stands for.
 */
function placesIn(live: string): (offset: number) => number {
  if (!live.includes('\r\n')) return (offset) => offset;
  const places: number[] = [];
  for (let place = 0; place <= live.length; place += 1) {
    if (live[place] !== '\n' || live[place - 1] !== '\r') places.push(place);
  }
  return (offset) => places[offset] ?? live.length;
}

/**
 * How long opening a room may take, in ms, for a change the API asks for. The API gives up after five seconds, and a
 * write of the file may take two of them.
 */
const OPEN_WITHIN_MS = 2500;

/**
 * Opens a room for a change, unless that took so long that the API may have given up: a change it reported as
 * failed must not be made all the same. Opening a document nobody has opened before waits for a rename under way.
 *
 * @throws {Error} When it took too long, with nothing changed; or when the room can not be opened.
 */
async function openInTime(hocuspocus: Pick<Hocuspocus, 'openDirectConnection'>, roomName: string) {
  const since = performance.now();
  const connection = await hocuspocus.openDirectConnection(roomName);
  if (performance.now() - since <= OPEN_WITHIN_MS) return connection;
  await connection.disconnect({ unloadImmediately: false });
  throw new Error('Opening the document took too long for the change to be made in time');
}

/**
 * Makes edits in the live collaborative document identified by the request, via a
 * server-side direct connection. `openDirectConnection` attaches to a room that is already open
 * (so connected editors see the change immediately) or loads a dormant one from its authoritative
 * Yjs state — never from the possibly-stale plain-text file. The edits are made in one transaction, and
 * only while the document holds the very text they were worked out on: anywhere else their places would
 * be other words, unless the request brings that text along to move them by. `disconnect()` forces the normal writeback (persisting the corrected Yjs state AND
 * plain text) and unloads the room if no one else is connected. When nothing was changed it does not, so
 * that the text in the answer is still the present one when it arrives.
 *
 * @param hocuspocus - The Hocuspocus instance owning the live documents.
 * @param request - The document identity, the edits, and the text they are for.
 * @returns Applied; or the text the document holds instead, with nothing changed.
 */
export async function applyEditsToDocument(
  hocuspocus: Pick<Hocuspocus, 'openDirectConnection'>,
  request: ApplyEditsRequest,
): Promise<VersionedEditsOutcome> {
  const roomName = `${request.projectId}/${request.yjsStateId}`;
  const connection = await openInTime(hocuspocus, roomName);
  // Set inside the transaction: the text of a document that holds another one, and the edits not made.
  const refused: { text: string | null } = { text: null };
  let leftOut = 0;
  try {
    await connection.transact((document) => {
      const text = document.getText(COLLAB_TEXT_NAME);
      const live = text.toString();
      let { edits } = request;
      if (textVersion(live) !== request.baseVersion) {
        const now = withUnixLineEndings(live);
        if (request.baseText === undefined) {
          refused.text = now;
          return;
        }
        edits = moveEdits(edits, withUnixLineEndings(request.baseText), now);
        leftOut = request.edits.length - edits.length;
      }
      const placeOf = placesIn(live);
      // Last one first, so that each finds its place where it was.
      for (const edit of edits.toReversed()) {
        const { insert } = edit;
        const from = placeOf(edit.from);
        const to = placeOf(edit.to);
        if (to > from) text.delete(from, to - from);
        const inserted = withUnixLineEndings(insert);
        if (inserted !== '') text.insert(from, inserted);
      }
    });
  } finally {
    await connection.disconnect({ unloadImmediately: refused.text === null });
  }
  return refused.text === null ? { kind: 'applied', leftOut } : { kind: 'changed', text: refused.text };
}

/**
 * Reconciles a Y.Text toward `target` with the minimal single-region splice: the common PREFIX and
 * (non-overlapping) common SUFFIX of `current` and `target` are left untouched, and only the
 * changed middle is deleted/inserted. This is at most one `delete` and one `insert` (or neither,
 * when `current === target`) rather than a full clear+rewrite — which preserves CRDT positions
 * (and any concurrent cursors) outside the changed region. MUST be called inside a Yjs transaction.
 *
 * @param ytext - The Y.Text to reconcile in place.
 * @param target - The content the text should end up containing.
 */
export function replaceTextMinimalDiff(ytext: Y.Text, target: string): void {
  const current = ytext.toString();
  if (current === target) return;

  const maxPrefix = Math.min(current.length, target.length);
  let prefix = 0;
  while (prefix < maxPrefix && current[prefix] === target[prefix]) prefix += 1;

  // Compare the tails of the two REMAINDERS (current.slice(prefix) vs target.slice(prefix)), so the
  // match can never reach back into the already-matched prefix on either side — that is the clamp.
  const maxSuffix = Math.min(current.length - prefix, target.length - prefix);
  let suffix = 0;
  while (suffix < maxSuffix && current[current.length - 1 - suffix] === target[target.length - 1 - suffix]) {
    suffix += 1;
  }

  // Both bounds count UTF-16 code units, and two characters outside the Basic Multilingual Plane
  // can share either half of their surrogate pair. A bound between the halves would have Yjs splice
  // one character apart, and it stores each lone half as U+FFFD, so the bound moves out to keep the
  // whole character in the changed middle. Only the matched (identical) halves are looked at, so the
  // same test holds for both strings.
  if (prefix > 0 && HIGH_SURROGATE.test(current[prefix - 1] ?? '')) prefix -= 1;
  if (suffix > 0 && LOW_SURROGATE.test(current[current.length - suffix] ?? '')) suffix -= 1;

  const deleteCount = current.length - prefix - suffix;
  if (deleteCount > 0) ytext.delete(prefix, deleteCount);

  const insertText = target.slice(prefix, target.length - suffix);
  if (insertText.length > 0) ytext.insert(prefix, insertText);
}

/** The first half of a surrogate pair, as one UTF-16 code unit (no `u` flag, so halves stay apart). */
const HIGH_SURROGATE = /^[\uD800-\uDBFF]$/;

/** The second half of a surrogate pair, as one UTF-16 code unit. */
const LOW_SURROGATE = /^[\uDC00-\uDFFF]$/;

/** What became of a whole-content change: it is in the document, or the save was refused, nothing changed. */
export type FullContentOutcome = { readonly kind: 'applied' } | { readonly kind: 'changed'; readonly version: string };

/** The change last landed in each room, per server, to recognise one that is delivered a second time. */
const landedChanges = new WeakMap<object, Map<string, string>>();

/**
 * Lands new content in the live collaborative document identified by the request, via a server-side
 * direct connection — the server side of a "pull remote changes" landing. Mirrors
 * {@link applyEditsToDocument}'s lifecycle exactly: `openDirectConnection` attaches to an already-open
 * room or loads a dormant one from its authoritative Yjs state; the document is changed inside a single
 * transaction; `disconnect()` forces the normal writeback (Yjs state + plain text) and unloads the room
 * if idle.
 *
 * Git takes its time, and people go on typing. With `request.base` only the difference between it and
 * `request.content` is applied (see {@link carryOver}), so that what was typed since git read the
 * document stays. The document takes over the line endings of what is landed, for its file; in the text
 * itself every line break is `\n`. Landing the same change again, as a retried operation does, changes nothing more.
 *
 * A person's save (`request.saved`) has not been written to the file: once the document holds it, the
 * file is written with exactly its bytes before this returns, so that the room knows what its file holds.
 * A save made against a version of the text (`request.baseVersion`) that the document has moved on from,
 * an agent's edit for instance, changes nothing and writes nothing: the person reads the text again.
 *
 * @param hocuspocus - The Hocuspocus instance owning the live documents.
 * @param request - The document identity, the target content, and what it was made from.
 * @param heldWritebacks - The file writes that wait for git; a landed document's is made at once, a
 *   save's waits for git as well.
 * @returns Applied; or, for a save whose text moved on from its base version, that the text changed, with
 *   the version it is at.
 */
export async function replaceDocumentContent(
  hocuspocus: Pick<Hocuspocus, 'openDirectConnection' | 'documents'>,
  request: ApplyFullContentRequest,
  heldWritebacks?: HeldWritebacks,
): Promise<FullContentOutcome> {
  const content = withUnixLineEndings(request.content);
  const base = request.base === undefined ? undefined : withUnixLineEndings(request.base);
  const roomName = `${request.projectId}/${request.yjsStateId}`;
  // Nobody has typed into a room that is closed and has nothing waiting for git. If it differs from the
  // base all the same, its stored state is older than the file, and that is not an edit to keep.
  const mayHoldEdits = hocuspocus.documents.has(roomName) || heldWritebacks?.isHeld(roomName) === true;
  const landed = landedChanges.get(hocuspocus) ?? new Map<string, string>();
  landedChanges.set(hocuspocus, landed);
  const change = createHash('sha256').update(JSON.stringify([base, content])).digest('hex');

  // Set inside the transaction when a save finds the text moved on from its base version.
  const refused: { version: string | null } = { version: null };
  const connection = await openInTime(hocuspocus, roomName);
  try {
    // Read once the room is loaded: a load takes in a file saved while the room was closed, by itself.
    const inFile = (await heldWritebacks?.currentFile(roomName)) ?? null;
    await connection.transact((document) => {
      const text = document.getText(COLLAB_TEXT_NAME);
      const live = text.toString();
      // A save that is here already is confirmed, whatever it was made against.
      if (request.baseVersion !== undefined && live !== content && textVersion(live) !== request.baseVersion) {
        refused.version = textVersion(live);
        return;
      }
      rememberLineEnding(document, request.content);
      if (inFile !== null) rememberFileBytes(document, inFile);
      if (base === undefined || !mayHoldEdits) {
        replaceTextMinimalDiff(text, content);
      } else if (landed.get(roomName) !== change || !holdsChange(base, content, live)) {
        for (const { from, to, insert } of carryOver(base, content, live)) {
          if (to > from) text.delete(from, to - from);
          if (insert !== '') text.insert(from, insert);
        }
      }
    });
    if (refused.version !== null) return { kind: 'changed', version: refused.version };
    landed.set(roomName, change);
    if (request.saved === true) {
      if (heldWritebacks === undefined || connection.document === null) throw new Error('A save needs the document and its file');
      await heldWritebacks.writeSaved(roomName, connection.document, Buffer.from(request.content, 'utf8'));
    }
  } finally {
    await connection.disconnect();
  }
  // A landing is git's own write, made at once; a person's save waits for git like any other.
  if (request.saved !== true) await heldWritebacks?.writeHeld(request.projectId, roomName);
  return { kind: 'applied' };
}

/** A request to apply a selection- and regex-aware replacement to one collaborative document. */
export interface StructuredApplyRequest {
  /** Project that owns the document. */
  projectId: string;
  /** Yjs state identifier — identifies the document's collaboration room. */
  yjsStateId: string;
  /** The query, re-evaluated against the live content inside the transaction. */
  query: SearchQuery;
  /** Literal replacement text, or a capture-group template in regex mode. */
  replacement: string;
  /** The confirmed `{ordinal, expectedText}` selections for this document. */
  selections: ReplaceSelection[];
}

/**
 * Applies a structured (selection- and regex-aware) replacement to the live collaborative document.
 *
 * Unlike {@link applyEditsToDocument}, whose caller works its edits out again when the text has changed, this re-runs the query against
 * the CURRENT live `Y.Text` **inside the direct-connection transaction**, computes exact match
 * spans, and rewrites only the confirmed selections — right-to-left so offsets stay valid. A span
 * whose live text no longer equals its `expectedText` is skipped (stale), so the operation merges
 * cleanly with concurrent edits and never over-writes. Re-matching late (rather than trusting
 * scan-time offsets) is what makes positional editing safe here. `disconnect()` forces the normal
 * writeback (Yjs blob + plain text) and unloads the room if idle.
 *
 * @param hocuspocus - The Hocuspocus instance owning the live documents.
 * @param engine - The RE2 engine used to re-match a regex query (same adapter as the API scan).
 * @param request - The document identity, query, replacement, and confirmed selections.
 * @returns The number of occurrences actually replaced (0 when the live content diverged from every
 *   selection — the caller must NOT then force a plain-text write).
 */
export async function applyStructuredReplacementToDocument(
  hocuspocus: Pick<Hocuspocus, 'openDirectConnection'>,
  engine: RegexEngine,
  request: StructuredApplyRequest,
): Promise<number> {
  const roomName = `${request.projectId}/${request.yjsStateId}`;
  const connection = await openInTime(hocuspocus, roomName);
  let applied = 0;
  try {
    await connection.transact((document) => {
      const ytext = document.getText(COLLAB_TEXT_NAME);
      const content = ytext.toString();
      const budget: MatchBudget = {
        maxMatches: STRUCTURED_APPLY_MAX_MATCHES,
        deadline: Date.now() + STRUCTURED_APPLY_BUDGET_MS,
      };
      const matched = computeMatches(content, request.query, engine, budget);
      if (!matched.success) return; // invalid pattern (already rejected upstream) → no-op
      const edits = selectSpans(matched.value, request.selections, request.replacement, request.query.mode);
      // Edits are right-to-left, so applying each one leaves earlier offsets valid.
      for (const edit of edits) {
        ytext.delete(edit.from, edit.to - edit.from);
        ytext.insert(edit.from, edit.replacement);
        applied += 1;
      }
    });
  } finally {
    await connection.disconnect();
  }
  return applied;
}

/**
 * Reads the live text of the collaborative document identified by the request WITHOUT loading a
 * room or triggering a writeback — a pure read.
 *
 * - If the room is currently loaded in memory (someone is editing it), its in-memory `Y.Doc` is the
 *   freshest source of truth and is read directly.
 * - Otherwise the persisted Yjs state is decoded in a throwaway `Y.Doc`. This is the same
 *   authoritative state `openDirectConnection` would have loaded, but without opening the room (and
 *   so without the store-on-disconnect writeback that a dormant-room open + disconnect would force).
 *
 * Unlike the plain-text file store, both paths reflect edits that have not yet been written back. The
 * text has the line endings of the file, so that whoever saves, copies or downloads it changes none.
 * Returns null when there is NO live source — a dormant room with no persisted Yjs state yet (such
 * as a document that has a record but was never actually opened/edited). That is not an error: the
 * caller falls back to the authoritative file store for such files.
 *
 * @param hocuspocus - The Hocuspocus instance owning the live documents (its `documents` map).
 * @param yjsStateStore - Store used to load the persisted Yjs state for a dormant room.
 * @param request - The document identity to read.
 * @param fileTexts - Gives a document's text the line endings of its file.
 * @returns The current document text, or null when no live source exists for it.
 */
export async function readDocumentContent(
  hocuspocus: Pick<Hocuspocus, 'documents'>,
  yjsStateStore: YjsStateStore,
  request: ReadContentRequest,
  fileTexts: FileTexts,
): Promise<string | null> {
  const roomName = `${request.projectId}/${request.yjsStateId}`;

  const loaded = hocuspocus.documents.get(roomName);
  if (loaded) return fileTexts.fileText(roomName, loaded);

  const state = await yjsStateStore.load(ProjectId.create(request.projectId), YjsStateId.create(request.yjsStateId));
  if (!state) return null;
  const document = new Y.Doc();
  try {
    Y.applyUpdate(document, state);
    // A file saved since this state last saw it is newer than the state: there is nothing live to read.
    if (!(await fileTexts.matchesFile(roomName, document))) return null;
    return await fileTexts.fileText(roomName, document);
  } finally {
    document.destroy();
  }
}
