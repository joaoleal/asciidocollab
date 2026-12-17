import { ProjectId } from '../../value-objects/ids/project-id';

/**
 * Port telling whether a git action is rewriting a project's files at this moment.
 *
 * The plain-text projection of an open document and git's working tree are the same files. Whoever
 * writes that projection asks here first, so that a save does not put the old text back over what git
 * just brought in, or bring back a file git just removed.
 */
export interface GitContentChangeMonitor {
  /**
   * Looks whether git is at work in the project's files now. An operation that only waits, in the
   * queue or for a person to settle its conflicts, leaves them alone and does not count.
   *
   * @param projectId - The project whose files to ask about.
   * @returns True while saving a file could collide with git.
   */
  isChangingContent(projectId: ProjectId): Promise<boolean>;
}
