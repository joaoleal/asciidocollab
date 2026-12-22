import { createHash } from 'node:crypto';
import type { LocalTransactionOrigin } from '@hocuspocus/server';
import type * as Y from 'yjs';
import { FILE_PROPERTIES } from './line-endings.js';

/** Key, in the document's file properties, of the digest of the bytes it last took from its file or wrote to it. */
const FILE_DIGEST = 'sha256';

/**
 * The origin of a change the caller saves itself: Hocuspocus then schedules no store for it, which would
 * keep the room loaded for another round after the one that made the change.
 */
export const SAVED_BY_CALLER: LocalTransactionOrigin = { source: 'local', skipStoreHooks: true };

/**
 * Digests a file's bytes.
 *
 * @param bytes - What a file holds.
 * @returns Their SHA-256, in hex.
 */
function digestOf(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * Remembers the bytes a document's file holds because the document just took them or wrote them. It is
 * kept in the document, so it is saved with it and outlives the server, like the line ending.
 *
 * @param document - The shared document.
 * @param bytes - What the file holds now.
 * @param origin - The origin of the change, when it is not made inside the caller's own transaction.
 * @returns True when that changed the document, which then has to be saved again.
 */
export function rememberFileBytes(document: Y.Doc, bytes: Uint8Array, origin?: LocalTransactionOrigin): boolean {
  const digest = digestOf(bytes);
  const properties = document.getMap(FILE_PROPERTIES);
  if (properties.get(FILE_DIGEST) === digest) return false;
  document.transact(() => properties.set(FILE_DIGEST, digest), origin);
  return true;
}

/**
 * Tells whether a file was saved some other way since its document last took it or wrote it: then the
 * file is newer than the document, and writing the document over it would lose that save. A document
 * saved before it kept any digest, and a file that is not there, say nothing.
 *
 * @param document - The shared document, live or as it was saved.
 * @param bytes - What the file holds now, or null when there is none.
 * @returns True when the document knows the bytes it left and the file holds others.
 */
export function fileMovedOn(document: Y.Doc, bytes: Uint8Array | null): boolean {
  const known = document.getMap(FILE_PROPERTIES).get(FILE_DIGEST);
  return typeof known === 'string' && bytes !== null && digestOf(bytes) !== known;
}
