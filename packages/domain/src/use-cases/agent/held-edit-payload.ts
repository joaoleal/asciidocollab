import type { FollowingRange } from '../../ports/storage/collaborative-document-service';
import type { JsonObject, JsonValue } from '../../types/json';
import { FileNodeId } from '../../value-objects/ids/file-node-id';

/** One change that waits for approval, with an anchor that follows its text until then. */
export interface HeldEdit {
  /** Follows the text through later edits. */
  readonly anchor: FollowingRange;
  /** The text that must still be there. */
  readonly expected: string;
  /** The text to put there. */
  readonly replacement: string;
}

/** The changes to one file that wait for approval. */
export interface HeldFileEdit {
  /** The file. */
  readonly fileNodeId: FileNodeId;
  /** The changes. */
  readonly edits: readonly HeldEdit[];
}

/**
 * Packs changes that wait for approval into the form they are stored in.
 *
 * @param fileNodeId - The file they are for; the review queue filters by it.
 * @param edits - The changes.
 * @returns The stored form.
 */
export function heldEditPayload(fileNodeId: FileNodeId, edits: readonly HeldEdit[]): JsonObject {
  return {
    fileNodeId: fileNodeId.value,
    edits: edits.map(({ anchor, expected, replacement }) => ({ anchor: Buffer.from(anchor).toString('base64'), expected, replacement })),
  };
}

/** Tells a stored object from every other stored value. */
function isObject(value: JsonValue): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Reads one stored change, or null when it is not one. */
function heldEditOf(value: JsonValue): HeldEdit | null {
  if (!isObject(value)) return null;
  const { anchor, expected, replacement } = value;
  if (typeof anchor !== 'string' || typeof expected !== 'string' || typeof replacement !== 'string') return null;
  return { anchor: new Uint8Array(Buffer.from(anchor, 'base64')), expected, replacement };
}

/**
 * Reads changes that waited for approval back from their stored form.
 *
 * @param payload - What {@link heldEditPayload} built.
 * @returns The file and its changes, or null when the stored form is not one of an edit.
 */
export function readHeldEdit(payload: JsonObject): HeldFileEdit | null {
  const { fileNodeId, edits } = payload;
  if (typeof fileNodeId !== 'string' || !Array.isArray(edits) || edits.length === 0) return null;
  const read = edits.map((edit: JsonValue) => heldEditOf(edit)).filter((edit) => edit !== null);
  return read.length === edits.length ? { fileNodeId: FileNodeId.create(fileNodeId), edits: read } : null;
}
