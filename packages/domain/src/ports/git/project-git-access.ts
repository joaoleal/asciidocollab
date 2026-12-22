import type { DomainError } from '../../errors/domain-error';
import type { Result } from '../../types/result';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { UserId } from '../../value-objects/ids/user-id';

/** Where a pending change stands in the working tree and the index. */
export type ProjectGitChangeState = 'staged' | 'unstaged' | 'untracked' | 'conflicted';

/** One uncommitted change of the working tree. */
export interface ProjectGitChange {
  /** Project path, without a leading slash. */
  readonly path: string;
  /** The path a renamed or copied file came from, or null. */
  readonly previousPath: string | null;
  /** What kind of change, as git names it (`added`, `modified`, `deleted`, `renamed`, …). */
  readonly changeType: string;
  /** Where it stands. */
  readonly state: ProjectGitChangeState;
}

/** The working tree's standing. */
export interface ProjectGitStatus {
  /** The branch checked out. */
  readonly branch: string;
  /** How the branch stands against its remote, such as `SYNCED`, `AHEAD` or `BEHIND`. */
  readonly syncStatus: string;
  /** Every uncommitted change. */
  readonly changes: readonly ProjectGitChange[];
}

/** One commit, as history lists it. */
export interface ProjectGitCommit {
  /** Its hash. */
  readonly hash: string;
  /** Its message. */
  readonly message: string;
  /** The author name git recorded. */
  readonly authorName: string;
  /** When it was authored. */
  readonly authoredAt: Date;
}

/** One page of a branch's history, newest first. */
export interface ProjectGitHistoryPage {
  /** The commits on this page. */
  readonly commits: readonly ProjectGitCommit[];
  /** Reads the next page, or null on the last. */
  readonly next: string | null;
}

/** Which page of history to read. */
export interface ProjectGitHistoryQuery {
  /** Only commits that touched this project path, or null for all. */
  readonly path: string | null;
  /** The page size. */
  readonly limit: number;
  /** The `next` of the previous page, or null for the first. */
  readonly cursor: string | null;
}

/** One file a commit changed. */
export interface ProjectGitChangedFile {
  /** Project path after the change, without a leading slash. */
  readonly path: string;
  /** The path before a rename or copy, or null. */
  readonly previousPath: string | null;
}

/** Which difference to read. */
export interface ProjectGitDiffQuery {
  /** Only this project path, or null for the whole tree. */
  readonly path: string | null;
  /** The earlier commit, given together with `to`; both null for the uncommitted changes. */
  readonly from: string | null;
  /** The later commit. */
  readonly to: string | null;
}

/** Commits that a push would send. */
export interface ProjectGitOutgoing {
  /** The commits, newest first. */
  readonly commits: readonly ProjectGitCommit[];
  /** Every path they touch. */
  readonly paths: readonly string[];
}

/**
 * Port to a project's git repository as the process that runs git answers for it. Every call is made for a
 * person, whose role that process checks again; it reports a refusal as a domain error, never by throwing.
 */
export interface ProjectGitAccess {
  /**
   * Reads the working tree's standing.
   *
   * @param projectId - Whose repository is used.
   * @param actorId - The person it is read for.
   * @returns The status, or why not.
   * @throws {Error} Only when the process that runs git cannot be reached.
   */
  status(projectId: ProjectId, actorId: UserId): Promise<Result<ProjectGitStatus, DomainError>>;

  /**
   * Reads one page of the checked-out branch's history.
   *
   * @param projectId - Whose repository is used.
   * @param actorId - The person it is read for.
   * @param query - The path and the page.
   * @returns The page, or why not.
   * @throws {Error} Only when the process that runs git cannot be reached.
   */
  history(projectId: ProjectId, actorId: UserId, query: ProjectGitHistoryQuery): Promise<Result<ProjectGitHistoryPage, DomainError>>;

  /**
   * Lists the files one commit changed.
   *
   * @param projectId - Whose repository is used.
   * @param actorId - The person it is read for.
   * @param commit - The commit's hash.
   * @returns The files, or why not.
   * @throws {Error} Only when the process that runs git cannot be reached.
   */
  changedFiles(projectId: ProjectId, actorId: UserId, commit: string): Promise<Result<readonly ProjectGitChangedFile[], DomainError>>;

  /**
   * Reads a difference as unified-diff text.
   *
   * @param projectId - Whose repository is used.
   * @param actorId - The person it is read for.
   * @param query - The path and the commits.
   * @returns The text, or why not.
   * @throws {Error} Only when the process that runs git cannot be reached.
   */
  diff(projectId: ProjectId, actorId: UserId, query: ProjectGitDiffQuery): Promise<Result<string, DomainError>>;

  /**
   * Lists what a push of the checked-out branch would send.
   *
   * @param projectId - Whose repository is used.
   * @param actorId - The person it is read for.
   * @returns The outgoing commits, or why not.
   * @throws {Error} Only when the process that runs git cannot be reached.
   */
  outgoing(projectId: ProjectId, actorId: UserId): Promise<Result<ProjectGitOutgoing, DomainError>>;

  /**
   * Commits some of the pending changes to the checked-out branch, as the person.
   *
   * @param projectId - Whose repository is used.
   * @param actorId - The person the commit is made by.
   * @param input - The message and the project paths to commit.
   * @param input.message - The commit message.
   * @param input.paths - The project paths whose changes the commit takes.
   * @returns The new commit, or why not.
   * @throws {Error} Only when the process that runs git cannot be reached.
   */
  commit(projectId: ProjectId, actorId: UserId, input: { readonly message: string; readonly paths: readonly string[] }): Promise<Result<ProjectGitCommit, DomainError>>;
}
