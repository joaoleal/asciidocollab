import { ProjectId } from '../../value-objects/ids/project-id';
import { YjsStateId } from '../../value-objects/ids/yjs-state-id';
import { Result } from '../../types/result';

/**
 * Port for replacing the ENTIRE live content of a document whose authoritative source of truth
 * is the collaborative Yjs document owned by the collaboration server.
 *
 * A server-side operation that lands externally-produced content (e.g., merging remote git
 * changes into a document that is open for collaborative editing) must NOT overwrite such a
 * document by writing the plain-text file store directly: the file store is only a projection of
 * the Yjs state, so a direct write is invisible to anyone editing the document live AND is
 * overwritten by the next Yjs writeback, silently reverting the change. Replacing the content
 * through this port routes it into the Yjs source of truth instead — it appears live for
 * connected editors and is persisted by the normal writeback.
 *
 * The same holds for a document with NO open room: its persisted Yjs state outranks the file when
 * the room next opens, so a file-only write would reopen showing the old text and be overwritten by
 * that session's writeback. Implementations therefore accept a dormant document too — loading its
 * authoritative state, reconciling it, and persisting both the Yjs state and the file.
 *
 * Implementations reconcile the live Yjs text toward `targetContent` with a minimal diff (rather
 * than a wholesale delete-and-insert), applied as a single Yjs transaction, so the change merges
 * cleanly with any concurrent edits and preserves collaborators' cursor positions where the text
 * around them is unchanged.
 *
 * Somebody may have typed since the content that `targetContent` was made from was read. Given that
 * content as `baseContent`, implementations apply only what differs between the two, so that nothing
 * typed in the meantime is lost, not even inside a passage the change replaces.
 */
export interface CollaborativeContentWriter {
  /**
   * Replaces the current text of the document identified by `yjsStateId` with `targetContent`.
   *
   * @param projectId - The project that owns the document.
   * @param yjsStateId - The Yjs state identifier of the document's collaborative room.
   * @param targetContent - The full document content the live document is reconciled toward.
   * @param baseContent - The content `targetContent` was made from. Whatever the live document holds
   *   beyond it is kept. Left out, the live document simply becomes `targetContent`.
   * @returns Success once the live document holds the change; or an error when the
   *   replacement could not be delivered (for instance, the collaboration server is unreachable).
   */
  replaceContent(
    projectId: ProjectId,
    yjsStateId: YjsStateId,
    targetContent: string,
    baseContent?: string,
  ): Promise<Result<void, Error>>;
}
