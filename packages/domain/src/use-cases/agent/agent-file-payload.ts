import type { PendingActionKind } from '@asciidocollab/primitives';
import type { JsonObject } from '../../types/json';
import { FileNodeId } from '../../value-objects/ids/file-node-id';
import { StagedAssetId } from '../../value-objects/ids/staged-asset-id';

/** A file an agent asked to delete, as the request stores it. */
export interface DeleteRequest {
  /** The file. */
  readonly fileNodeId: FileNodeId;
  /** Its project path when the agent asked; the file must still be there. */
  readonly path: string;
}

/** A delete that waits for approval, with what the file held when the agent asked. */
export interface HeldDeleteRequest extends DeleteRequest {
  /** The digest of its content then, or null when nothing was stored for it; it must not have changed since. */
  readonly contentSha256: string | null;
}

/** A file an agent asked to move or rename. */
export interface MoveRequest extends DeleteRequest {
  /** Where it goes, as a project path without a leading slash. */
  readonly newPath: string;
}

/** New bytes for a binary file, kept aside until approval. */
export interface ReplaceRequest {
  /** The file. */
  readonly fileNodeId: FileNodeId;
  /** Its project path when the agent asked; the file must still be there. */
  readonly path: string;
  /** Where the new bytes wait. */
  readonly stagedAssetId: StagedAssetId;
  /** The digest the agent read; the bytes must not have changed since. */
  readonly baseSha256: string;
}

/** A new file an agent asked to create while every write waits for approval. */
export type CreateRequest =
  | {
      /** A text file with its content. */
      readonly form: 'create';
      /** Where it goes. */
      readonly path: string;
      /** Its whole text. */
      readonly content: string;
    }
  | {
      /** A binary file whose bytes wait aside. */
      readonly form: 'upload';
      /** Where it goes. */
      readonly path: string;
      /** Where the bytes wait. */
      readonly stagedAssetId: StagedAssetId;
    };

/**
 * Packs a delete request.
 *
 * @param request - The file, its path and what it holds.
 * @returns The stored form; `fileNodeId` lets the review queue and the agent's own reads find the file.
 */
export function deletePayload({ fileNodeId, path, contentSha256 }: HeldDeleteRequest): JsonObject {
  return { fileNodeId: fileNodeId.value, path, contentSha256 };
}

/**
 * Packs a move request.
 *
 * @param request - The file, its path and where it goes.
 * @returns The stored form.
 */
export function movePayload({ fileNodeId, path, newPath }: MoveRequest): JsonObject {
  return { fileNodeId: fileNodeId.value, path, newPath };
}

/**
 * Packs a binary replacement.
 *
 * @param request - The file, where its new bytes wait and the digest they replace.
 * @returns The stored form.
 */
export function replacePayload({ fileNodeId, path, stagedAssetId, baseSha256 }: ReplaceRequest): JsonObject {
  return { fileNodeId: fileNodeId.value, path, stagedAssetId: stagedAssetId.value, baseSha256 };
}

/**
 * Packs a new file that waits for approval.
 *
 * @param request - The text, or where the bytes wait, and the path.
 * @returns The stored form.
 */
export function createPayload(request: CreateRequest): JsonObject {
  return request.form === 'create'
    ? { form: 'create', path: request.path, content: request.content }
    : { form: 'upload', path: request.path, stagedAssetId: request.stagedAssetId.value };
}

/** Reads a stored id, or null when it is not a valid one. */
/** A commit an agent asked for, waiting for approval. */
export interface CommitRequest {
  /** The commit message. */
  readonly message: string;
  /** The project paths whose changes it takes, without a leading slash. */
  readonly files: readonly string[];
}

/**
 * Builds the payload of a waiting commit; it is a `DIRECT_WRITE` told apart by its `form`.
 *
 * @param request - The message and the files.
 * @returns What the action stores, as JSON.
 */
export function commitPayload({ message, files }: CommitRequest): JsonObject {
  return { form: 'commit', message, files: [...files] };
}

/**
 * Reads a waiting commit back.
 *
 * @param payload - The stored payload.
 * @returns The commit, or null for a payload of another form or one that cannot be read.
 */
export function readCommitRequest(payload: JsonObject): CommitRequest | null {
  const { form, message, files } = payload;
  if (form !== 'commit' || typeof message !== 'string' || !Array.isArray(files)) return null;
  const named = files.filter((file): file is string => typeof file === 'string');
  return named.length === files.length ? { message, files: named } : null;
}

function idOf<T>(value: unknown, create: (raw: string) => T): T | null {
  if (typeof value !== 'string') return null;
  try {
    return create(value);
  } catch {
    return null;
  }
}

/**
 * Reads back which file a request is about.
 *
 * @param payload - The stored form of any request about one file.
 * @returns The file and its path, or null when the stored form names none.
 */
function readTarget(payload: JsonObject): DeleteRequest | null {
  const fileNodeId = idOf(payload.fileNodeId, (raw) => FileNodeId.create(raw));
  const { path } = payload;
  return fileNodeId === null || typeof path !== 'string' ? null : { fileNodeId, path };
}

/**
 * Reads a delete request back.
 *
 * @param payload - What {@link deletePayload} built.
 * @returns The request, or null when the stored form is not one.
 */
export function readDeleteRequest(payload: JsonObject): HeldDeleteRequest | null {
  const target = readTarget(payload);
  const { contentSha256 } = payload;
  if (target === null || (contentSha256 !== null && typeof contentSha256 !== 'string')) return null;
  return { ...target, contentSha256 };
}

/**
 * Reads a move request back.
 *
 * @param payload - What {@link movePayload} built.
 * @returns The request, or null when the stored form is not one.
 */
export function readMoveRequest(payload: JsonObject): MoveRequest | null {
  const target = readTarget(payload);
  const { newPath } = payload;
  return target === null || typeof newPath !== 'string' ? null : { ...target, newPath };
}

/**
 * Reads a binary replacement back.
 *
 * @param payload - What {@link replacePayload} built.
 * @returns The request, or null when the stored form is not one.
 */
export function readReplaceRequest(payload: JsonObject): ReplaceRequest | null {
  const target = readTarget(payload);
  const stagedAssetId = idOf(payload.stagedAssetId, (raw) => StagedAssetId.create(raw));
  const { baseSha256 } = payload;
  if (target === null || stagedAssetId === null || typeof baseSha256 !== 'string') return null;
  return { ...target, stagedAssetId, baseSha256 };
}

/**
 * Reads a waiting new file back. An edit that waits for approval is stored under the same kind and has no
 * `form`, so it reads as null here.
 *
 * @param payload - What {@link createPayload} built.
 * @returns The request, or null when the stored form is not one.
 */
export function readCreateRequest(payload: JsonObject): CreateRequest | null {
  const { form, path, content } = payload;
  if (typeof path !== 'string') return null;
  if (form === 'create') return typeof content === 'string' ? { form, path, content } : null;
  if (form !== 'upload') return null;
  const stagedAssetId = idOf(payload.stagedAssetId, (raw) => StagedAssetId.create(raw));
  return stagedAssetId === null ? null : { form, path, stagedAssetId };
}

/**
 * Lists the project paths a request names besides its files: the path of a new file, where a moved one goes and
 * the files of a commit. An agent may only learn about a request when every one is still inside its paths.
 *
 * @param payload - The stored request.
 * @returns The paths, without a leading slash.
 */
export function pendingActionPaths(payload: JsonObject): string[] {
  const paths: string[] = [];
  for (const key of ['path', 'newPath']) {
    const value = payload[key];
    if (typeof value === 'string') paths.push(value);
  }
  const { files } = payload;
  if (Array.isArray(files)) for (const file of files) if (typeof file === 'string') paths.push(file);
  return paths;
}

/** Where the new bytes of a waiting binary write are, and which file they replace. */
export interface StagedBytesSource {
  /** The staged bytes. */
  readonly stagedAssetId: StagedAssetId;
  /** The file they replace, or null when they make a new one. */
  readonly replacedFileId: FileNodeId | null;
  /** The project path the bytes go to. */
  readonly path: string;
}

/**
 * Finds the staged bytes a waiting action would write: a binary replacement's, or a new binary file's.
 *
 * @param kind - What the action does.
 * @param payload - The stored request.
 * @returns Where the bytes are, or null for an action that writes none.
 */
export function stagedBytesOf(kind: PendingActionKind, payload: JsonObject): StagedBytesSource | null {
  if (kind === 'BINARY_REPLACE') {
    const replacement = readReplaceRequest(payload);
    return replacement === null
      ? null
      : { stagedAssetId: replacement.stagedAssetId, replacedFileId: replacement.fileNodeId, path: replacement.path };
  }
  if (kind !== 'DIRECT_WRITE') return null;
  const created = readCreateRequest(payload);
  return created?.form === 'upload' ? { stagedAssetId: created.stagedAssetId, replacedFileId: null, path: created.path } : null;
}
