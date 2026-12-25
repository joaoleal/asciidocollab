import { ProjectId } from '../../value-objects/ids/project-id';
import { YjsStateId } from '../../value-objects/ids/yjs-state-id';
import { Result } from '../../types/result';
import { TextEdit } from '../../text/carry-over';

/** Edits worked out on one version of a document's text, which mean nothing in any other. */
export interface VersionedTextEdits {
  /** The version (`textVersion`) of the text the edits were worked out on. */
  readonly baseVersion: string;
  /** The edits in the coordinates of that text with `\n` line breaks: in order, none overlapping. */
  readonly edits: readonly TextEdit[];
  /**
   * That text itself, for edits that are to be made whatever was typed since: each moves along with it,
   * and only one whose place was typed in is left out. Without it, edits for another text change nothing.
   */
  readonly baseText?: string;
}

/** What became of edits: they are in the document, or it holds another text by now and none is. */
export type VersionedEditsOutcome =
  | {
      readonly kind: 'applied';
      /** How many edits were left out because someone typed in their place; only ever with a `baseText`. */
      readonly leftOut: number;
    }
  | {
      /** The document moved on from the version the edits were worked out on; nothing was changed. */
      readonly kind: 'changed';
      /** What it holds now, with `\n` line breaks, to work the edits out again. */
      readonly text: string;
    };

/**
 * Port for mutating a document whose authoritative content is the collaborative
 * Yjs document owned by the collaboration server.
 *
 * A server-side operation (e.g., the cross-file reference rewrite after a file
 * move/rename) must NOT edit such a document by writing the plain-text file
 * store directly: the file store is only a projection of the Yjs state, so a
 * direct write is invisible to anyone editing the document live AND is
 * overwritten by the next Yjs writeback, silently reverting the change. Applying
 * the edit through this port routes it into the Yjs source of truth instead — it
 * appears live for connected editors and is persisted by the normal writeback.
 *
 * Only the caller knows which places in a text it means: the same characters elsewhere may be a code
 * sample. Implementations therefore apply the edits by position, as a single Yjs transaction, and only
 * while the document still holds the very text they were worked out on, unless they come with that text.
 */
export interface CollaborativeContentEditor {
  /**
   * Applies edits to the document identified by `yjsStateId`.
   *
   * @param projectId - The project that owns the document.
   * @param yjsStateId - The Yjs state identifier of the document's collaborative room.
   * @param edits - The edits and the text they are for.
   * @returns On success, whether they were applied, or the text the document holds instead of the one
   *   they were worked out on; or an error when the edits could not be delivered.
   */
  applyEdits(
    projectId: ProjectId,
    yjsStateId: YjsStateId,
    edits: VersionedTextEdits,
  ): Promise<Result<VersionedEditsOutcome, Error>>;
}
