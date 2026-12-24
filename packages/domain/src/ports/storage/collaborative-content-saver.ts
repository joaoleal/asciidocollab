import { ProjectId } from '../../value-objects/ids/project-id';
import { YjsStateId } from '../../value-objects/ids/yjs-state-id';
import { Result } from '../../types/result';
import { CollaborativeDocumentUnavailableError } from '../../errors/content/collaborative-document-unavailable';
import { ApplyOutcomeUnknownError } from '../../errors/content/apply-outcome-unknown';
import { TextChangedError } from '../../errors/content/text-changed';

/**
 * Why a save was not confirmed: refused before it ran, so nothing was written
 * (`CollaborativeDocumentUnavailableError`); refused because the live text moved on from the version the
 * save was made against, nothing written (`TextChangedError`); or sent with its answer lost on the way
 * back, so it may have landed (`ApplyOutcomeUnknownError`).
 */
export type SaveHandOffError = CollaborativeDocumentUnavailableError | TextChangedError | ApplyOutcomeUnknownError;

/**
 * Port for a whole-file save that the collaboration server lands and writes itself.
 *
 * A room may be loaded without anyone in it a browser session would show: an agent's read or write opens
 * one. Were the file written beside such a room, the room would not know the bytes its file holds, and
 * the two would drift apart. So the collaboration server puts the text into the document and writes the
 * file, as one step it orders with the room's own write-backs.
 */
export interface CollaborativeContentSaver {
  /**
   * Makes the document hold `content`, then writes `content` into its file byte for byte.
   *
   * @param projectId - The project that owns the document.
   * @param yjsStateId - The Yjs state identifier of the document's collaborative room.
   * @param content - The whole saved text, with the line endings the file is to have.
   * @param baseVersion - The version of the text the save was made against (see `textVersion`). When
   *   given, the save lands only while the live text is still at that version, or already holds
   *   `content`; left out, the save replaces whatever the document holds.
   * @returns Success once the document holds the text and the file has it, or waits for git to be done
   *   with the project's files; "unavailable" when the collaboration server could not be reached or
   *   refused, nothing written; "text changed", with the live version, when the live text moved on from
   *   `baseVersion`, nothing written; "outcome unknown" when the answer was lost (a timeout, a broken
   *   connection), the save perhaps landed. Saving the same text again is harmless, so a caller confirms a
   *   lost save by offering it again.
   */
  saveContent(projectId: ProjectId, yjsStateId: YjsStateId, content: string, baseVersion?: string): Promise<Result<void, SaveHandOffError>>;
}
