import {
  CommitHookRejectedError,
  GitCommandFailedError,
  GitOperationInProgressError,
  NothingStagedError,
  PermissionDeniedError,
  ProjectNotFoundError,
  RepositoryNotConnectedError,
  UnresolvedConflictsError,
  WorkingTreeMissingError,
} from '@asciidocollab/domain';
import type {
  DomainError,
  ProjectGitAccess,
  ProjectGitChangedFile,
  ProjectGitCommit,
  ProjectGitDiffQuery,
  ProjectGitHistoryPage,
  ProjectGitHistoryQuery,
  ProjectGitOutgoing,
  ProjectGitStatus,
  ProjectId,
  Result,
  UserId,
} from '@asciidocollab/domain';
import type { GitWorkerResult } from './git-worker-envelope';
import type { GitWorkerClient, GitWorkerPreviewCommit } from './http-git-worker-client';

/** The worker calls the adapter makes. */
export type ProjectGitWorker = Pick<GitWorkerClient, 'getStatus' | 'getHistory' | 'listChangedFiles' | 'getDiff' | 'previewPush' | 'commitChanges'>;

/** Builds the domain error for a refusal the worker named, by the error's stable name. */
const WORKER_ERRORS: Readonly<Record<string, (projectId: ProjectId, hookMessage: string | undefined) => DomainError>> = {
  GitOperationInProgressError: () => new GitOperationInProgressError(),
  RepositoryNotConnectedError: () => new RepositoryNotConnectedError(),
  ProjectNotFoundError: (projectId) => new ProjectNotFoundError(projectId.value),
  InsufficientRoleError: () => new PermissionDeniedError(),
  NothingStagedError: () => new NothingStagedError(),
  UnresolvedConflictsError: () => new UnresolvedConflictsError(),
  WorkingTreeMissingError: () => new WorkingTreeMissingError(),
  CommitHookRejectedError: (_projectId, hookMessage) => new CommitHookRejectedError(hookMessage ?? ''),
};

/**
 * Turns the worker's answer into a domain result. A refusal the domain does not know by name becomes a
 * failed git command, so nothing the worker says is lost as an unexpected shape.
 *
 * @param projectId - The project asked about, for a not-found refusal.
 * @param answer - The worker's envelope.
 * @param read - Maps the worker's data.
 * @returns The domain result.
 */
function resultOf<T, U>(projectId: ProjectId, answer: GitWorkerResult<T>, read: (data: T) => U): Result<U, DomainError> {
  if (answer.ok) return { success: true, value: read(answer.data) };
  const known = Object.hasOwn(WORKER_ERRORS, answer.error) ? WORKER_ERRORS[answer.error] : undefined;
  const error = known === undefined ? new GitCommandFailedError(`The git worker refused: ${answer.error}`) : known(projectId, answer.hookMessage);
  return { success: false, error };
}

/** Maps a commit the worker listed. */
function commitOf({ hash, message, authorName, authoredAt }: GitWorkerPreviewCommit): ProjectGitCommit {
  return { hash, message, authorName, authoredAt: new Date(authoredAt) };
}

/**
 * {@link ProjectGitAccess} over the git worker, the only process that runs git. The worker runs the people's
 * status, history, diff and commit use cases for the person named, checking their role again.
 */
export class GitWorkerProjectGitAccess implements ProjectGitAccess {
  /**
   * @param client - The API's client of the git worker.
   */
  constructor(private readonly client: ProjectGitWorker) {}

  /** @inheritdoc */
  async status(projectId: ProjectId, actorId: UserId): Promise<Result<ProjectGitStatus, DomainError>> {
    const answer = await this.client.getStatus({ projectId: projectId.value, actorId: actorId.value });
    return resultOf(projectId, answer, ({ currentBranch, syncStatus, changes }) => ({
      branch: currentBranch,
      syncStatus,
      changes: changes.map(({ path, previousPath, changeType, state }) => ({ path, previousPath: previousPath ?? null, changeType, state })),
    }));
  }

  /** @inheritdoc */
  async history(projectId: ProjectId, actorId: UserId, query: ProjectGitHistoryQuery): Promise<Result<ProjectGitHistoryPage, DomainError>> {
    const answer = await this.client.getHistory({
      projectId: projectId.value,
      actorId: actorId.value,
      limit: query.limit,
      ...(query.path === null ? {} : { path: query.path }),
      ...(query.cursor === null ? {} : { cursor: query.cursor }),
    });
    return resultOf(projectId, answer, ({ commits, nextCursor }) => ({ commits: commits.map((commit) => commitOf(commit)), next: nextCursor }));
  }

  /** @inheritdoc */
  async changedFiles(projectId: ProjectId, actorId: UserId, commit: string): Promise<Result<readonly ProjectGitChangedFile[], DomainError>> {
    const answer = await this.client.listChangedFiles({ projectId: projectId.value, actorId: actorId.value, commit });
    return resultOf(projectId, answer, ({ files }) => files.map(({ path, oldPath }) => ({ path, previousPath: oldPath ?? null })));
  }

  /** @inheritdoc */
  async diff(projectId: ProjectId, actorId: UserId, query: ProjectGitDiffQuery): Promise<Result<string, DomainError>> {
    const answer = await this.client.getDiff({
      projectId: projectId.value,
      actorId: actorId.value,
      ...(query.path === null ? {} : { path: query.path }),
      ...(query.from === null || query.to === null ? {} : { from: query.from, to: query.to }),
    });
    return resultOf(projectId, answer, ({ unified }) => unified);
  }

  /** @inheritdoc */
  async outgoing(projectId: ProjectId, actorId: UserId): Promise<Result<ProjectGitOutgoing, DomainError>> {
    const answer = await this.client.previewPush({ projectId: projectId.value, actorId: actorId.value });
    return resultOf(projectId, answer, ({ outgoingCommits, changedPaths }) => ({
      commits: outgoingCommits.map((commit) => commitOf(commit)),
      paths: [...changedPaths],
    }));
  }

  /** @inheritdoc */
  async commit(
    projectId: ProjectId,
    actorId: UserId,
    input: { readonly message: string; readonly paths: readonly string[] },
  ): Promise<Result<ProjectGitCommit, DomainError>> {
    const answer = await this.client.commitChanges({ projectId: projectId.value, actorId: actorId.value, message: input.message, paths: [...input.paths] });
    return resultOf(projectId, answer, ({ commit }) => commitOf(commit));
  }
}
