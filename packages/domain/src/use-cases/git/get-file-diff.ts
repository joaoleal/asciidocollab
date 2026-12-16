import { ProjectId } from '../../value-objects/ids/project-id';
import { FilePath } from '../../value-objects/files/file-path';
import { toRepositoryRelativePath } from '../../value-objects/files/repository-path';
import { isCommitHash } from '../../value-objects/git/commit-hash';
import { FileNode } from '../../entities/file-node';
import { GitFileVersion, GitPendingChangeType, GitReadPort } from '../../ports/git/git-command-runner';
import { GitRepositoryRepository } from '../../ports/project/git-repository.repository';
import { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import { DocumentRepository } from '../../ports/file-tree/document.repository';
import { CollaborationSessionRepository } from '../../ports/project/collaboration-session.repository';
import { CollaborativeContentReader } from '../../ports/storage/collaborative-content-reader';
import { Logger } from '../../ports/observability/logger';
import { DomainError } from '../../errors/domain-error';
import { RepositoryNotConnectedError } from '../../errors/git/repository-not-connected';
import { GitCommandFailedError } from '../../errors/git/git-command-failed';
import { ValidationError } from '../../errors/common/validation-error';
import { resolveDownloadContentSource } from '../project/download-content-source';
import { Result } from '../../types/result';

/**
 * The most bytes either side of a file diff may carry. A side above it is reported as too large and
 * its text is not sent: a diff viewer that has to align and highlight two multi-megabyte documents
 * in the browser stops being usable long before the transfer itself becomes a problem.
 */
export const FILE_DIFF_MAX_CONTENT_BYTES = 1024 * 1024;

/** Everything `GetFileDiffUseCase.execute` needs. */
export interface GetFileDiffInput {
  /** The project whose repository to read. */
  readonly projectId: ProjectId;
  /** The file after the change — repository-relative or in the file tree's leading-slash form. */
  readonly path: string;
  /** The file before the change, for a rename or copy; same forms as `path`. */
  readonly oldPath?: string;
  /** The commit whose change to read, by hash. Omitted for the uncommitted working tree. */
  readonly commit?: string;
}

/**
 * Both full texts of one changed file. When `isBinary` or `tooLarge` is set, both texts are empty —
 * there is nothing a line diff could show — and a side that does not exist is an empty string.
 */
export interface FileDiff {
  /** Repository-relative path after the change. */
  readonly path: string;
  /** Repository-relative path before the change, when it differs from `path`. */
  readonly oldPath?: string;
  /** The kind of change, derived from which sides exist. */
  readonly status: GitPendingChangeType;
  /** The text before the change. */
  readonly oldContent: string;
  /** The text after the change. */
  readonly newContent: string;
  /** True when either side is not text. */
  readonly isBinary: boolean;
  /** True when either side exceeds {@link FILE_DIFF_MAX_CONTENT_BYTES}. */
  readonly tooLarge: boolean;
}

/**
 * Reads both full texts of one changed file — before and after a commit, or HEAD and the uncommitted
 * working tree — for a diff viewer that aligns, highlights and collapses the two documents itself.
 *
 * In the working-tree mode, a file open in the collaborative editor contributes its LIVE text as the
 * new side, not its possibly stale working-tree copy (the same rule `GetDiffUseCase` applies); if that
 * live read fails outright the diff is refused rather than shown stale. A commit's sides are history
 * and never involve live content.
 *
 * Read-only and lock-free, like the other history reads.
 */
export class GetFileDiffUseCase {
  /**
   * @param gitRepositoryRepo - Confirms the project has a connected repository.
   * @param commandRunner - Reads the file's two sides.
   * @param fileNodeRepo - Maps the requested path to its file node.
   * @param documentRepo - Resolves a file node's document to find its live collaborative state.
   * @param collaborationSessionRepo - Tells whether a document has an active collaborative session.
   * @param collaborativeContentReader - Reads a document's current live text.
   * @param logger - Optional sink for best-effort diagnostics.
   */
  constructor(
    private readonly gitRepositoryRepo: GitRepositoryRepository,
    private readonly commandRunner: GitReadPort,
    private readonly fileNodeRepo: FileNodeRepository,
    private readonly documentRepo: DocumentRepository,
    private readonly collaborationSessionRepo: CollaborationSessionRepository,
    private readonly collaborativeContentReader: CollaborativeContentReader,
    private readonly logger?: Logger,
  ) {}

  /**
   * Reads the two sides of `input.path` across the requested change.
   *
   * @param input - The project, the file (and its previous path), and the optional commit hash.
   * @returns The file's two texts and flags; a {@link ValidationError} when a path leaves the
   *   repository, `commit` is not a bare hash, or the file exists on neither side; a
   *   {@link RepositoryNotConnectedError} when the project has no repository link; a
   *   {@link GitCommandFailedError} when an open file's live text could not be read, or the one the
   *   read itself fails with.
   */
  async execute(input: GetFileDiffInput): Promise<Result<FileDiff, DomainError>> {
    const path = toRepositoryRelativePath(input.path);
    const oldPath = input.oldPath === undefined ? undefined : toRepositoryRelativePath(input.oldPath);
    if (path === null || oldPath === null) {
      return { success: false, error: new ValidationError('The file path is not a repository-relative path.') };
    }
    if (input.commit !== undefined && !isCommitHash(input.commit)) {
      return { success: false, error: new ValidationError('The commit must be given as a commit hash.') };
    }

    const repository = await this.gitRepositoryRepo.findByProjectId(input.projectId);
    if (repository === null) {
      return { success: false, error: new RepositoryNotConnectedError() };
    }

    const renamedFrom = oldPath !== undefined && oldPath !== path ? oldPath : undefined;
    const read = await this.commandRunner.readFileVersions(input.projectId, {
      ...(input.commit === undefined ? {} : { commit: input.commit }),
      path,
      ...(renamedFrom === undefined ? {} : { oldPath: renamedFrom }),
      maxBytes: FILE_DIFF_MAX_CONTENT_BYTES,
    });
    if (!read.success) return read;

    let newSide = read.value.new;
    if (input.commit === undefined) {
      const live = await this.readLiveSide(input.projectId, path);
      if (!live.success) return live;
      if (live.value !== null) newSide = live.value;
    }

    return toFileDiff(path, renamedFrom, read.value.old, newSide);
  }

  /**
   * The working-tree new side taken from the collaborative editor, when the file is open there:
   * `null` when it is not (the on-disk copy stands), a failure when it is but cannot be read.
   */
  private async readLiveSide(
    projectId: ProjectId,
    path: string,
  ): Promise<Result<GitFileVersion | null, GitCommandFailedError>> {
    const node = await this.findNodeByPath(projectId, path);
    if (!node) return { success: true, value: null };

    const source = await resolveDownloadContentSource(
      {
        documentRepo: this.documentRepo,
        collaborationSessionRepo: this.collaborationSessionRepo,
        collaborativeContentReader: this.collaborativeContentReader,
        logger: this.logger,
      },
      projectId,
      node,
      'fail',
    );
    if (source.kind === 'unavailable') {
      return {
        success: false,
        error: new GitCommandFailedError(`The current content of '${path}' could not be read`),
      };
    }
    if (source.kind !== 'inline') return { success: true, value: null };
    if (source.bytes.length > FILE_DIFF_MAX_CONTENT_BYTES) return { success: true, value: { kind: 'tooLarge' } };
    return { success: true, value: { kind: 'text', content: source.bytes.toString('utf8') } };
  }

  /** Finds the file node whose path matches the given repository-relative path. */
  private async findNodeByPath(projectId: ProjectId, path: string): Promise<FileNode | null> {
    const target = FilePath.create('/' + path).value;
    for (const node of await this.fileNodeRepo.findByProjectId(projectId)) {
      if (node.path.value === target) return node;
    }
    return null;
  }
}

/** Folds the two sides into the wire-ready {@link FileDiff}, deriving the change kind from them. */
function toFileDiff(
  path: string,
  oldPath: string | undefined,
  oldSide: GitFileVersion,
  newSide: GitFileVersion,
): Result<FileDiff, DomainError> {
  if (oldSide.kind === 'absent' && newSide.kind === 'absent') {
    return { success: false, error: new ValidationError('The file is not part of this change.') };
  }
  const isBinary = oldSide.kind === 'binary' || newSide.kind === 'binary';
  const tooLarge = oldSide.kind === 'tooLarge' || newSide.kind === 'tooLarge';
  const showsText = !isBinary && !tooLarge;
  let status: GitPendingChangeType = 'modified';
  if (oldSide.kind === 'absent') status = 'added';
  else if (newSide.kind === 'absent') status = 'removed';
  else if (oldPath !== undefined) status = 'renamed';
  return {
    success: true,
    value: {
      path,
      ...(oldPath === undefined ? {} : { oldPath }),
      status,
      oldContent: showsText && oldSide.kind === 'text' ? oldSide.content : '',
      newContent: showsText && newSide.kind === 'text' ? newSide.content : '',
      isBinary,
      tooLarge,
    },
  };
}
