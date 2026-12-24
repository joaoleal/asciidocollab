import { CONTENT_CHANGING_GIT_OPERATION_KINDS } from '../types/git-operation-kind';
import type { Result } from '../types/result';
import { GitOperationInProgressError } from '../errors/git/git-operation-in-progress';
import type { GitOperationRepository } from '../ports/git/git-operation-repository';
import type { ProjectContentWrites } from '../ports/git/project-content-writes';
import { ProjectId } from '../value-objects/ids/project-id';

/**
 * Keeps writes to a project's files and git's own changes to them apart. A write is announced before
 * git's state is looked up and stays announced until it is over, and git waits for announced writes
 * before it touches the files, so git can never begin between the look and the write. Every writer of
 * project files goes through here: browser routes, agent routes, approvals and accepts.
 */
export class GitWriteGuard {
  /**
   * @param contentWrites - Where writes are announced for git to wait on.
   * @param gitOperations - Where the project's active git operation is looked up.
   */
  constructor(
    private readonly contentWrites: ProjectContentWrites,
    private readonly gitOperations: GitOperationRepository,
  ) {}

  /**
   * Runs a write unless git is changing the project's files.
   *
   * @param projectId - The project whose files are written.
   * @param work - The write; it runs inside the announcement, once git is known to be idle.
   * @returns The work's value, or `GitOperationInProgressError` without running it while an import,
   *   pull, branch switch, discard or undo is active for the project.
   * @throws {Error} Whatever `work` throws; the announcement is released either way.
   */
  async during<T>(projectId: ProjectId, work: () => Promise<T>): Promise<Result<T, GitOperationInProgressError>> {
    return this.contentWrites.during(projectId, async () => {
      const active = await this.gitOperations.findActiveOperation(projectId);
      if (active !== null && CONTENT_CHANGING_GIT_OPERATION_KINDS.includes(active.kind)) {
        return { success: false, error: new GitOperationInProgressError() };
      }
      return { success: true, value: await work() };
    });
  }
}
