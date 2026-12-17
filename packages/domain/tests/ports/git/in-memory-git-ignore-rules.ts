import type { GitIgnoreRules } from '../../../src/ports/git/git-ignore-rules';
import type { ProjectId } from '../../../src/value-objects/ids/project-id';
import type { Result } from '../../../src/types/result';
import { GitCommandFailedError } from '../../../src/errors/git/git-command-failed';

/** In-memory managed `.gitignore` per project: outdated until written, unless marked current. */
export class InMemoryGitIgnoreRules implements GitIgnoreRules {
  private readonly current = new Set<string>();
  private failure: string | null = null;
  /** Every project whose rules were written, in call order. */
  readonly writes: ProjectId[] = [];
  /** Called on each write, before it is recorded; lets a test observe what else holds at that moment. */
  onWrite: (projectId: ProjectId) => void = () => undefined;

  /** Marks a project's `.gitignore` as already holding its saved patterns. */
  markCurrent(projectId: ProjectId): void {
    this.current.add(projectId.value);
  }

  /** Makes the next write fail with `message`. */
  failNextWrite(message: string): void {
    this.failure = message;
  }

  /** Whether the project's rules were written, or marked current. */
  async ignoreRulesAreCurrent(projectId: ProjectId): Promise<boolean> {
    return this.current.has(projectId.value);
  }

  /** Records the write and marks the project current, or fails once as configured. */
  async writeIgnoreRules(projectId: ProjectId): Promise<Result<void, GitCommandFailedError>> {
    this.onWrite(projectId);
    if (this.failure !== null) {
      const message = this.failure;
      this.failure = null;
      return { success: false, error: new GitCommandFailedError(message) };
    }
    this.writes.push(projectId);
    this.current.add(projectId.value);
    return { success: true, value: undefined };
  }
}
