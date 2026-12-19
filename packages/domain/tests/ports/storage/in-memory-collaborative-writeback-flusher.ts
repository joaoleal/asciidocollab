import { CollaborativeWritebackFlusher, FlushWritebacksOptions } from '../../../src/ports/storage/collaborative-writeback-flusher';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { Result } from '../../../src/types/result';

/**
 * In-memory {@link CollaborativeWritebackFlusher} for domain tests. It records every flushed project
 * and runs an optional observer at flush time, so a test can assert what had (or had not yet)
 * happened when the flush ran — e.g. that no working-tree read preceded it.
 */
export class InMemoryCollaborativeWritebackFlusher implements CollaborativeWritebackFlusher {
  /** Every project a flush was requested for, in call order. */
  readonly flushedProjects: ProjectId[] = [];
  /** For every flush, whether the caller said it is the git action that holds the project. */
  readonly forRunningGitAction: boolean[] = [];
  private nextFailure: Error | undefined;

  /** @param onFlush - Optional observer invoked synchronously each time a flush runs. */
  constructor(private readonly onFlush?: () => void) {}

  /** Force the next flush to fail with `error`. One-shot. */
  failNext(error: Error): void {
    this.nextFailure = error;
  }

  async flushPendingWritebacks(projectId: ProjectId, options: FlushWritebacksOptions = {}): Promise<Result<void, Error>> {
    this.flushedProjects.push(projectId);
    this.forRunningGitAction.push(options.forRunningGitAction === true);
    this.onFlush?.();
    if (this.nextFailure) {
      const error = this.nextFailure;
      this.nextFailure = undefined;
      return { success: false, error };
    }
    return { success: true, value: undefined };
  }
}
