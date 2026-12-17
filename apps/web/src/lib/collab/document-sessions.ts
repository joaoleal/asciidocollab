import type * as Y from 'yjs';
import { collabRoomName } from '@/lib/editor-config';
import { DocumentSession, type DocumentSessionOptions, type SessionFile } from '@/lib/collab/document-session';
import { forgetOutdatedPageText, keepOutdatedPageText, readOutdatedPageText } from '@/lib/collab/outdated-page-text';

/*
 * Every open document session of this page. One document has at most one, so an edit can never end up in
 * two diverging copies. An editor that closes lets go of its session; it is then closed as well, unless the
 * server has not acknowledged all of its text. In that case it stays here, working in the background, until
 * the server has. Nothing is kept beyond this page, with one exception: text that a page older than the
 * server could not deliver is kept in browser storage for its user, because only a reload brings code the
 * server accepts, and the editor offers it again after that (see `outdated-page-text.ts`).
 */

/** How far unsent text has got: on its way to the server, or held up until it can be sent. */
export type UnsentState = 'sending' | 'waiting';

/** Typed text that is not in any open editor and that the server does not have. */
export interface HeldText {
  /** Identifies the entry to {@link discardHeldText} and {@link readHeldText}. */
  readonly id: string;
  /** The file it was typed in. */
  readonly fileName: string;
  /**
   * `waiting` gets through by itself, `blocked` needs the server to change its mind, `outdated` needs the
   * page reloaded and the text typed in again, `deleted` never gets through.
   */
  readonly state: 'waiting' | 'blocked' | 'outdated' | 'deleted';
  /** Whether an `outdated` text is kept in the browser, to be offered again after the reload. */
  readonly keptForReload?: boolean;
}

interface Entry {
  readonly session: DocumentSession;
  users: number;
  /** Set when its text was given up, such as by signing out: it closes with its editor. */
  abandoned: boolean;
}

const NOTHING_HELD: readonly HeldText[] = [];

const entries = new Map<string, Entry>();
const entriesByDocument = new WeakMap<Y.Doc, Entry>();
/** Text of deleted files. Nothing is connected for it any more; it is only there to be copied. */
const undeliverable = new Map<string, { fileName: string; text: string }>();
const listeners = new Set<() => void>();
let heldTexts: readonly HeldText[] = NOTHING_HELD;
let nextUndeliverableId = 1;
/** The text each outdated session has kept in browser storage, so that giving it up forgets it there too. */
const keptForReload = new WeakMap<DocumentSession, string>();

function askBeforeLeaving(event: Event): void {
  event.preventDefault();
}

function heldState(session: DocumentSession): HeldText['state'] {
  const { refusal } = session.view;
  if (refusal === 'outdated') return 'outdated';
  return session.readOnly || refusal === 'not-accepted' ? 'blocked' : 'waiting';
}

function listHeldTexts(): HeldText[] {
  const held: HeldText[] = [...undeliverable].map(([id, { fileName }]) => ({ id, fileName, state: 'deleted' }));
  for (const [id, { session, users }] of entries) {
    // Connected and accepted, it is on its way: not worth mentioning after every quick file switch.
    const onItsWay = session.view.connectionState === 'synced' && !session.readOnly;
    if (users > 0 || onItsWay) continue;
    const state = heldState(session);
    const fileName = session.options.file?.name ?? 'a file';
    held.push(state === 'outdated' ? { id, fileName, state, keptForReload: keptForReload.has(session) } : { id, fileName, state });
  }
  return held;
}

/** Keeps the text of a session the server refused as outdated, once, while somebody may still want it. */
function keepForReload({ session, abandoned }: Entry): void {
  if (abandoned || !session.unsent || session.view.refusal !== 'outdated' || keptForReload.has(session)) return;
  const text = session.text();
  if (keepOutdatedPageText(session.options, text)) keptForReload.set(session, text);
}

/** Gives up a session's text, also where it was kept for a reload. */
function abandon(entry: Entry): void {
  entry.abandoned = true;
  const kept = keptForReload.get(entry.session);
  if (kept === undefined) return;
  forgetOutdatedPageText(entry.session.options, kept);
  keptForReload.delete(entry.session);
}

function update(): void {
  for (const entry of entries.values()) keepForReload(entry);
  for (const [room, entry] of entries) {
    const { session } = entry;
    if (entry.users > 0) continue;
    const gone = session.view.refusal === 'file-deleted';
    if (session.unsent && !entry.abandoned && !gone) continue;
    if (session.unsent && !entry.abandoned) {
      undeliverable.set(`deleted-${nextUndeliverableId}`, {
        fileName: session.options.file?.name ?? 'a file',
        text: session.text(),
      });
      nextUndeliverableId += 1;
    }
    entries.delete(room);
    session.dispose();
  }

  if (hasUnsentText()) globalThis.addEventListener('beforeunload', askBeforeLeaving);
  else globalThis.removeEventListener('beforeunload', askBeforeLeaving);

  const held = listHeldTexts();
  if (JSON.stringify(held) !== JSON.stringify(heldTexts)) heldTexts = held;
  for (const listener of listeners) listener();
}

/**
 * Opens a document for an editor, or hands back the session that still holds its unsent text.
 *
 * @param options - The room, its user and file.
 * @returns The one session of that document; give it back with {@link releaseSession}.
 */
export function acquireSession(options: DocumentSessionOptions): DocumentSession {
  keepOnlySessionsOf(options.userId);
  const room = collabRoomName(options.projectId, options.yjsStateId);
  const existing = entries.get(room);
  if (existing) {
    // Closing the editor took the user's presence back, and no field can be set on an absent one.
    if (existing.users === 0) existing.session.provider.awareness?.setLocalState({});
    existing.users += 1;
    update();
    return existing.session;
  }
  const entry: Entry = { session: new DocumentSession(options, update), users: 1, abandoned: false };
  entries.set(room, entry);
  entriesByDocument.set(entry.session.doc, entry);
  return entry.session;
}

/**
 * Gives a session back when its editor closes. It goes on in the background while it has unsent text.
 *
 * @param session - The session from {@link acquireSession}.
 */
export function releaseSession(session: DocumentSession): void {
  const entry = entriesByDocument.get(session.doc);
  if (!entry) return;
  entry.users -= 1;
  // Nobody is looking at the file any more, so it must not show up as open for others.
  if (entry.users === 0) session.provider.awareness?.setLocalState(null);
  update();
}

/**
 * Gives up everything held for anybody but this user: another person's text must neither be readable nor
 * sent in the name of whoever signed in after them.
 *
 * @param userId - The signed-in user; when unknown, nothing is given up.
 */
export function keepOnlySessionsOf(userId: string | undefined): void {
  if (userId === undefined) return;
  const foreign = [...entries.values()].filter(
    ({ session }) => session.options.userId !== undefined && session.options.userId !== userId,
  );
  if (foreign.length === 0) return;
  for (const entry of foreign) abandon(entry);
  undeliverable.clear();
  update();
}

/** Gives up all unsent text of this page, as signing out does. Open editors close theirs when they go. */
export function abandonAllSessions(): void {
  for (const entry of entries.values()) abandon(entry);
  undeliverable.clear();
  update();
}

/**
 * Whether leaving the page now would lose text.
 *
 * @returns True while any document, open or not, has text the server has not acknowledged.
 */
export function hasUnsentText(): boolean {
  return [...entries.values()].some(({ session, abandoned }) => session.unsent && !abandoned);
}

/**
 * Subscribes to every change of the sessions of this page.
 *
 * @param listener - Called after each change.
 * @returns Ends the subscription.
 */
export function subscribeToSessions(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * How far the typing in an open document has got.
 *
 * @param sharedDocument - The document of an open editor.
 * @returns Null when the server has everything, or when the document has no session.
 */
export function unsentStateOf(sharedDocument: Y.Doc | null | undefined): UnsentState | null {
  const session = sharedDocument ? entriesByDocument.get(sharedDocument)?.session : undefined;
  if (!session?.unsent) return null;
  return session.view.connectionState === 'synced' && !session.readOnly ? 'sending' : 'waiting';
}

/**
 * The texts that no open editor shows and that the server does not have.
 *
 * @returns One entry per file; the same array until something about them changes.
 */
export function getHeldTexts(): readonly HeldText[] {
  return heldTexts;
}

/**
 * The text behind a {@link HeldText}, so that it can be copied.
 *
 * @param id - The entry's id.
 * @returns The whole text of the file as it was typed, or empty when the entry is gone.
 */
export function readHeldText(id: string): string {
  return undeliverable.get(id)?.text ?? entries.get(id)?.session.text() ?? '';
}

/**
 * Gives up one held text.
 *
 * @param id - The entry's id.
 */
export function discardHeldText(id: string): void {
  undeliverable.delete(id);
  const entry = entries.get(id);
  if (entry) abandon(entry);
  update();
}

/**
 * The file behind a session that is still there, for opening it again while the server cannot say how.
 *
 * @param projectId - The project the file is in.
 * @param nodeId - The file's node id.
 * @returns What opened the file before, or null when no session holds it.
 */
export function findSessionFile(projectId: string, nodeId: string): SessionFile | null {
  for (const { session, abandoned } of entries.values()) {
    const { file } = session.options;
    if (!abandoned && session.options.projectId === projectId && file?.nodeId === nodeId) return file;
  }
  return null;
}

/**
 * Whether the text of a document this page could not deliver, because the server refused the page as
 * outdated, is kept in the browser to be offered again after the reload.
 *
 * @param sharedDocument - The document of an open editor.
 * @returns False as well when nothing needed keeping or the browser refused to store it.
 */
export function isKeptForReload(sharedDocument: Y.Doc | null | undefined): boolean {
  const session = sharedDocument ? entriesByDocument.get(sharedDocument)?.session : undefined;
  return session !== undefined && keptForReload.has(session);
}

/**
 * Text an earlier, outdated page could not deliver for a document, to be offered to its author. Only
 * offered once the document is open for editing here, and only when it differs from what the document
 * now holds.
 *
 * @param sharedDocument - The document of an open editor.
 * @returns The whole text as it was typed then, or null when there is nothing to offer.
 */
export function offeredOutdatedPageText(sharedDocument: Y.Doc | null | undefined): string | null {
  const session = sharedDocument ? entriesByDocument.get(sharedDocument)?.session : undefined;
  if (session === undefined || keptForReload.has(session)) return null;
  const { view } = session;
  if (!view.hasSynced || view.connectionState !== 'synced' || view.refusal !== null || session.readOnly) return null;
  const kept = readOutdatedPageText(session.options);
  return kept === null || kept === session.text() ? null : kept;
}

/**
 * Forgets text that was offered with {@link offeredOutdatedPageText}, once it is restored or given up.
 * Text kept again since then stays.
 *
 * @param sharedDocument - The document it was offered for.
 * @param text - The text that was offered.
 */
export function forgetOfferedOutdatedPageText(sharedDocument: Y.Doc, text: string): void {
  const session = entriesByDocument.get(sharedDocument)?.session;
  if (session === undefined) return;
  forgetOutdatedPageText(session.options, text);
  update();
}
