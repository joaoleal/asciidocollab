import type { ProjectId } from '../../value-objects/ids/project-id';
import type { Result } from '../../types/result';
import type { GitCommandFailedError } from '../../errors/git/git-command-failed';

/**
 * Keeps a connected project's managed `.gitignore` in step with the ignore patterns its owner saved,
 * so a pattern takes effect on the next look at the project's changes instead of only on the next
 * connect. Files git already tracks stay tracked: an ignore rule only keeps new files out.
 */
export interface GitIgnoreRules {
  /**
   * Tells whether the project's `.gitignore` already holds the managed rules and the saved patterns.
   * A cheap read, safe without the project's guard.
   *
   * @param projectId - The project whose working tree to look at.
   * @returns True when nothing needs writing, including for a project without a working tree, or
   *   whose patterns cannot be read.
   */
  ignoreRulesAreCurrent(projectId: ProjectId): Promise<boolean>;

  /**
   * Rewrites the managed sections of the project's `.gitignore`, keeping every line outside them.
   * Call it under the project's guard, so no pull or switch is writing the same file.
   *
   * @param projectId - The project whose working tree to write.
   * @returns Success once the file holds the current rules; a `GitCommandFailedError` when it could
   *   not be written.
   */
  writeIgnoreRules(projectId: ProjectId): Promise<Result<void, GitCommandFailedError>>;
}
