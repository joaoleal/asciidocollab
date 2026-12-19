import { ProjectId } from '../../value-objects/ids/project-id';
import { Result } from '../../types/result';

/** How far a flush may go. */
export interface FlushWritebacksOptions {
  /**
   * Set by the git action that holds the project, before its own git command: write even though a git
   * action is running. Everybody else's flush leaves the files alone while git is at work in them.
   */
  readonly forRunningGitAction?: boolean;
}

/**
 * Port for pushing a project's not-yet-persisted collaborative edits into the plain-text file store
 * — the project's git working tree — on demand.
 *
 * The collaboration server writes a live document back to the file store on a debounce, so for a
 * few seconds after every keystroke the working tree lags what the editor shows (and already
 * reports as saved). A reader that inspects the working tree itself, rather than a single
 * document's live text — git status behind the commit dialog — must flush first, or it reports
 * "nothing to commit" for an edit the author can see.
 *
 * Implementations run every pending write-back of the project's open documents now and resolve once
 * they have landed; a document with nothing pending is left alone.
 */
export interface CollaborativeWritebackFlusher {
  /**
   * Runs the project's pending collaborative write-backs and waits for them to land.
   *
   * @param projectId - The project whose open documents to flush.
   * @param options - Whether the caller is the git action that holds the project.
   * @returns Success once every pending write-back has landed; or an error when the flush could not
   *   be delivered (for instance, the collaboration server is unreachable or did not answer in time).
   */
  flushPendingWritebacks(projectId: ProjectId, options?: FlushWritebacksOptions): Promise<Result<void, Error>>;
}
