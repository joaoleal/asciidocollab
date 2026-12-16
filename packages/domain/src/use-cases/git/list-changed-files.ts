import { ProjectId } from '../../value-objects/ids/project-id';
import { isCommitHash } from '../../value-objects/git/commit-hash';
import { GitChangedFile, GitReadPort } from '../../ports/git/git-command-runner';
import { GitRepositoryRepository } from '../../ports/project/git-repository.repository';
import { CollaborativeWritebackFlusher } from '../../ports/storage/collaborative-writeback-flusher';
import { Logger } from '../../ports/observability/logger';
import { DomainError } from '../../errors/domain-error';
import { RepositoryNotConnectedError } from '../../errors/git/repository-not-connected';
import { ValidationError } from '../../errors/common/validation-error';
import { Result } from '../../types/result';

/** Everything `ListChangedFilesUseCase.execute` needs. */
export interface ListChangedFilesInput {
  /** The project whose repository to read. */
  readonly projectId: ProjectId;
  /** The commit whose changes to list, by hash. Omitted for the uncommitted working tree. */
  readonly commit?: string;
}

/** What `ListChangedFilesUseCase.execute` returns on success. */
export interface ListChangedFilesResult {
  /** Every changed file, in path order. */
  readonly files: readonly GitChangedFile[];
}

/**
 * Lists the files one commit changed, or the files the uncommitted working tree changed — the file
 * list a whole-change diff viewer shows beside the selected file's diff. Only paths and change kinds:
 * the file contents are read one file at a time by `GetFileDiffUseCase`, so a change touching
 * thousands of files costs one listing, not thousands of reads.
 *
 * Read-only and lock-free, like the other history reads. For the working tree it first flushes the
 * project's pending collaborative write-backs (when a flusher is wired), because a live edit reaches
 * the working tree only once its debounced write-back fires; without the flush, a file edited
 * seconds ago would be missing from the list. The flush is best-effort — a failure is logged and the
 * list is still read.
 */
export class ListChangedFilesUseCase {
  /**
   * @param gitRepositoryRepo - Confirms the project has a connected repository.
   * @param commandRunner - Lists the changed files.
   * @param logger - Optional sink for best-effort diagnostics.
   * @param writebackFlusher - Optional flusher that lands pending live edits in the working tree
   *   before it is listed.
   */
  constructor(
    private readonly gitRepositoryRepo: GitRepositoryRepository,
    private readonly commandRunner: GitReadPort,
    private readonly logger?: Logger,
    private readonly writebackFlusher?: CollaborativeWritebackFlusher,
  ) {}

  /**
   * Lists the files changed by `input.commit`, or by the working tree when it is omitted.
   *
   * @param input - The project, and the optional commit hash.
   * @returns The changed files; a {@link ValidationError} when `commit` is not a bare commit hash, a
   *   {@link RepositoryNotConnectedError} when the project has no repository link, or the
   *   `GitCommandFailedError` the listing itself fails with (for example, an unknown commit).
   */
  async execute(input: ListChangedFilesInput): Promise<Result<ListChangedFilesResult, DomainError>> {
    if (input.commit !== undefined && !isCommitHash(input.commit)) {
      return { success: false, error: new ValidationError('The commit must be given as a commit hash.') };
    }

    const repository = await this.gitRepositoryRepo.findByProjectId(input.projectId);
    if (repository === null) {
      return { success: false, error: new RepositoryNotConnectedError() };
    }

    if (input.commit === undefined && this.writebackFlusher) {
      const flushed = await this.writebackFlusher.flushPendingWritebacks(input.projectId);
      if (!flushed.success) {
        this.logger?.warn('Could not flush pending collaborative write-backs before listing changed files', {
          projectId: input.projectId.value,
          error: flushed.error.message,
        });
      }
    }

    const listed = await this.commandRunner.listChangedFiles(
      input.projectId,
      input.commit === undefined ? {} : { commit: input.commit },
    );
    if (!listed.success) return listed;
    return { success: true, value: { files: listed.value } };
  }
}
