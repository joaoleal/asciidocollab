import { ProjectId } from '../../value-objects/ids/project-id';
import { YjsStateId } from '../../value-objects/ids/yjs-state-id';
import { Result } from '../../types/result';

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
   * @returns Success once the document holds the text and the file has it, or waits for git to be done
   *   with the project's files; an error when the collaboration server could not be reached or refused,
   *   in which case the save may or may not have landed.
   */
  saveContent(projectId: ProjectId, yjsStateId: YjsStateId, content: string): Promise<Result<void, Error>>;
}
