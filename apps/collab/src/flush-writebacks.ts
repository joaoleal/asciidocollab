import type { Hocuspocus } from '@hocuspocus/server';
import type { HeldWritebacks } from './apply-edits.js';

/** A request to run every pending write-back of one project's loaded documents now. */
export interface FlushWritebacksRequest {
  /** Project whose loaded document rooms are flushed. */
  projectId: string;
  /** Whether the git action that holds the project asks, so that files are written although git is at work. */
  forRunningGitAction?: boolean;
}

/**
 * The debounce key Hocuspocus files a room's pending `onStoreDocument` run under (see its
 * `storeDocumentHooks`). Not part of its documented surface, so it is named once here; the
 * real-server tests of {@link flushProjectWritebacks} fail if an upgrade ever renames it.
 */
function storeDebounceId(documentName: string): string {
  return `onStoreDocument-${documentName}`;
}

/**
 * Runs every PENDING write-back of the project's loaded document rooms immediately, and waits for any
 * write-back already in flight, so the plain-text projection on disk (the project's git working tree)
 * holds what the editors currently show.
 *
 * A live edit reaches the file store only when the debounced store fires, seconds later. A reader of
 * the working tree that runs inside that window — git status behind the commit dialog — otherwise
 * reports "nothing to commit" for text the editor already shows as saved.
 *
 * Only rooms with pending or running store work are touched: a room whose write-back already happened
 * is not stored again, so a frequently polled caller does not rewrite every open document each time.
 * A store that fails is logged and absorbed by Hocuspocus itself (the document stays in memory), so
 * this never rejects on a single room's persistence failure.
 *
 * @param hocuspocus - The Hocuspocus instance owning the live documents and their store debouncer.
 * @param request - The project whose rooms to flush, and on whose behalf.
 * @param heldWritebacks - The files that wait. Those that wait because git is at work in them go on waiting,
 *   except for the git action itself, which needs them before it reads the files; the others are tried again.
 * @returns How many rooms had store work this call ran or waited for.
 * @throws {Error} When a file that waited could not be written, so that the files lack text.
 */
export async function flushProjectWritebacks(
  hocuspocus: Pick<Hocuspocus, 'documents' | 'debouncer'>,
  request: FlushWritebacksRequest,
  heldWritebacks?: HeldWritebacks,
): Promise<number> {
  const roomPrefix = `${request.projectId}/`;
  const pending: Promise<unknown>[] = [];
  for (const [documentName, document] of hocuspocus.documents) {
    if (!documentName.startsWith(roomPrefix)) continue;
    const debounceId = storeDebounceId(documentName);
    if (hocuspocus.debouncer.isDebounced(debounceId)) {
      pending.push(Promise.resolve(hocuspocus.debouncer.executeNow(debounceId)));
    } else if (document.saveMutex.isLocked()) {
      pending.push(document.saveMutex.waitForUnlock());
    }
  }
  await Promise.all(pending);
  await (request.forRunningGitAction ? heldWritebacks?.writeHeld(request.projectId) : heldWritebacks?.writeWaiting(request.projectId));
  return pending.length;
}
