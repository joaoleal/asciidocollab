import { createHash } from 'node:crypto';
import type { LocalTransactionOrigin } from '@hocuspocus/server';
import type * as Y from 'yjs';
import { withUnixLineEndings } from '@asciidocollab/domain';
import { COLLAB_TEXT_NAME } from '@asciidocollab/shared';
import { FILE_PROPERTIES } from './line-endings.js';

/** Key, in the document's file properties, of the digest of the bytes it last took from its file or wrote to it. */
const FILE_DIGEST = 'sha256';

/**
 * Key, in the document's file properties, of the digest of the text those bytes hold, as the document
 * holds a text: with `\n` line breaks. A document whose text still has that digest has nothing in it its
 * file lacks.
 */
const TEXT_DIGEST = 'textSha256';

/**
 * The text each document in memory last had in common with its file. Kept beside the document, not in it:
 * in it, every write-back would send the whole text to everyone in the room once more.
 */
const syncedTexts = new WeakMap<Y.Doc, string>();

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
function digestOf(bytes: Uint8Array | string): string {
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
  const text = withUnixLineEndings(Buffer.from(bytes).toString('utf8'));
  syncedTexts.set(document, text);
  const textDigest = digestOf(text);
  const properties = document.getMap(FILE_PROPERTIES);
  if (properties.get(FILE_DIGEST) === digest && properties.get(TEXT_DIGEST) === textDigest) return false;
  document.transact(() => {
    properties.set(FILE_DIGEST, digest);
    properties.set(TEXT_DIGEST, textDigest);
  }, origin);
  return true;
}

/**
 * The text a document last had in common with its file: what both changes since then are changes of.
 * Known while the document stays in memory, and for a document just loaded whose text nobody has changed
 * since it last took its file or wrote it.
 *
 * @param document - The shared document.
 * @returns That text, or null when the document holds edits whose starting point is lost.
 */
export function syncedText(document: Y.Doc): string | null {
  const known = syncedTexts.get(document);
  if (known !== undefined) return known;
  const live = document.getText(COLLAB_TEXT_NAME).toString();
  if (document.getMap(FILE_PROPERTIES).get(TEXT_DIGEST) !== digestOf(live)) return null;
  syncedTexts.set(document, live);
  return live;
}

/**
 * Tells whether a document has taken its file or written it before, so that there is one.
 *
 * @param document - The shared document, live or as it was saved.
 * @returns True when it remembers the bytes of its file.
 */
export function knowsItsFile(document: Y.Doc): boolean {
  return typeof document.getMap(FILE_PROPERTIES).get(FILE_DIGEST) === 'string';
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
