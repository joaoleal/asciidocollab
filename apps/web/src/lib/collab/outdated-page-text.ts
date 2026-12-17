import { OUTDATED_PAGE_TEXT_KEY_PREFIX, collabRoomName } from '@/lib/editor-config';

/*
 * A page older than the collaboration server can not deliver what was typed in it, and only a reload
 * brings code the server accepts. The text is kept in browser storage across that reload, so that the
 * editor can offer it again; it is never applied without the author choosing so.
 */

/** Whose text it is and in which document, which together name where it is kept. */
export interface OutdatedPageTextOwner {
  /** The signed-in user who typed it; without one nothing is kept, so nobody else is offered it. */
  readonly userId?: string;
  /** The project of the document. */
  readonly projectId: string;
  /** The document's collaborative state. */
  readonly yjsStateId: string;
}

function keyOf({ userId, projectId, yjsStateId }: OutdatedPageTextOwner): string | null {
  if (userId === undefined) return null;
  return `${OUTDATED_PAGE_TEXT_KEY_PREFIX}${userId}:${collabRoomName(projectId, yjsStateId)}`;
}

/**
 * Keeps the text of a document across a reload.
 *
 * @param owner - Who typed it, and where.
 * @param text - The whole text of the document as the page has it.
 * @returns Whether it is kept; false when the user is unknown or the browser refuses to store it.
 */
export function keepOutdatedPageText(owner: OutdatedPageTextOwner, text: string): boolean {
  const key = keyOf(owner);
  if (key === null) return false;
  try {
    localStorage.setItem(key, text);
    return localStorage.getItem(key) === text;
  } catch {
    // Storage full or turned off: the page still offers the text for copying.
    return false;
  }
}

/**
 * The text kept for a document.
 *
 * @param owner - Who typed it, and where.
 * @returns The text, or null when none is kept for this user and document.
 */
export function readOutdatedPageText(owner: OutdatedPageTextOwner): string | null {
  const key = keyOf(owner);
  if (key === null) return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * Forgets the text kept for a document, unless it has been replaced by other text since.
 *
 * @param owner - Who typed it, and where.
 * @param text - The text that was offered and is now restored or given up.
 */
export function forgetOutdatedPageText(owner: OutdatedPageTextOwner, text: string): void {
  const key = keyOf(owner);
  if (key === null) return;
  try {
    if (localStorage.getItem(key) === text) localStorage.removeItem(key);
  } catch {
    // Nothing can be forgotten where nothing could be stored.
  }
}
