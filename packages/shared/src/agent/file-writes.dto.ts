/** @file Answers of the agent interface's file writes: created, uploaded, replaced, moved and staged files. */

/** A file an agent created, uploaded or replaced. */
export interface AgentWrittenFileDto {
  /** The file's id. */
  id: string;
  /** Its project path, without a leading slash. */
  path: string;
  /** A binary's `sha256:<hex>`, the `If-Match` for its next replacement; null for text, whose version comes with a read. */
  version: string | null;
}

/** A file an agent moved or renamed. */
export interface AgentMovedFileDto {
  /** The file's id, unchanged by the move. */
  id: string;
  /** Its project path now, without a leading slash. */
  path: string;
  /** Why a reference to the file could not be rewritten, one sentence each. */
  referenceWarnings: string[];
}

/** A file write a person must approve first; nothing changed yet. */
export interface AgentPendingWriteDto {
  /** What waits for the decision; follow it at `pending-actions/{id}`. */
  pendingActionId: string;
}

/** Bytes kept aside for a binary suggestion, named by the suggestion's `stagedAssetId`. */
export interface AgentStagedAssetDto {
  /** The id a suggestion names. */
  id: string;
  /** The type the bytes were declared and checked as. */
  mediaType: string;
  /** Their size in bytes. */
  size: number;
  /** Their digest, as `sha256:<hex>`. */
  version: string;
  /** ISO time they are discarded at, if the suggestion naming them has not closed before. */
  expiresAt: string;
}
