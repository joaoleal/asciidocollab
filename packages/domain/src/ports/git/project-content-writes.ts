import { ProjectId } from '../../value-objects/ids/project-id';

/**
 * Port through which the processes that write a project's files and the process that runs git in them
 * stay out of each other's way.
 *
 * Looking whether git is at work and then writing leaves a moment in between, in which git may begin.
 * So a writer announces itself first and looks then; git says it is at work first and then waits for
 * whoever had announced itself. Whichever comes first, one of the two always sees the other.
 */
export interface ProjectContentWrites {
  /**
   * Announces a write for as long as it runs. Whether git is at work must be looked up inside `write`.
   *
   * @param projectId - The project whose files are written.
   * @param write - Looks whether it may write, and writes.
   * @returns What `write` returns.
   */
  during<T>(projectId: ProjectId, write: () => Promise<T>): Promise<T>;

  /**
   * Waits for the writes that are announced at the moment of the call. Later ones are not waited for:
   * they find git at work. One whose process died stops counting by itself after a while.
   *
   * @param projectId - The project git is about to work in.
   * @param timeoutMs - The longest to wait.
   * @returns True once they are over; false when the time ran out first.
   */
  areFinished(projectId: ProjectId, timeoutMs: number): Promise<boolean>;
}
