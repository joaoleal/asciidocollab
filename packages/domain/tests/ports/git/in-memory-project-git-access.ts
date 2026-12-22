import type {
  DomainError,
  ProjectGitAccess,
  ProjectGitChange,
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
} from '../../../src';
import { RepositoryNotConnectedError } from '../../../src';

/** A commit of the fake repository with the files it changed. */
export interface FakeCommit extends ProjectGitCommit {
  /** The files it changed. */
  readonly files: readonly ProjectGitChangedFile[];
}

/** One project's repository as the fake keeps it. */
export interface FakeRepository {
  /** The branch checked out. */
  branch: string;
  /** Its standing against the remote. */
  syncStatus: string;
  /** The uncommitted changes. */
  changes: ProjectGitChange[];
  /** The history, newest first. */
  commits: FakeCommit[];
  /** How many of the newest commits a push would send. */
  unpushed: number;
  /** The unified diff of each file, by path; the whole-tree diff is all of them in path order. */
  diffs: Map<string, string>;
}

/** A call the fake answered, as made. */
export interface FakeGitCall {
  /** Which method. */
  readonly method: keyof ProjectGitAccess;
  /** The project's id. */
  readonly projectId: string;
  /** The person's id. */
  readonly actorId: string;
}

/**
 * Hand-written in-memory {@link ProjectGitAccess}: one repository per project, keyed by the project id's value.
 * A project without one answers {@link RepositoryNotConnectedError}, as the process that runs git does.
 */
export class InMemoryProjectGitAccess implements ProjectGitAccess {
  /** The repositories, by project id. */
  readonly repositories = new Map<string, FakeRepository>();
  /** Every call, in order. */
  readonly calls: FakeGitCall[] = [];
  /** When set, every call answers this error instead. */
  failure: DomainError | null = null;
  private sequence = 0;

  /**
   * Connects a repository to a project.
   *
   * @param projectId - The project.
   * @param repository - What it holds; an empty one on `main` by default.
   * @returns The repository, to change further.
   */
  connect(projectId: ProjectId, repository: Partial<FakeRepository> = {}): FakeRepository {
    const created: FakeRepository = { branch: 'main', syncStatus: 'SYNCED', changes: [], commits: [], unpushed: 0, diffs: new Map(), ...repository };
    this.repositories.set(projectId.value, created);
    return created;
  }

  /** @inheritdoc */
  async status(projectId: ProjectId, actorId: UserId): Promise<Result<ProjectGitStatus, DomainError>> {
    return this.answer('status', projectId, actorId, ({ branch, syncStatus, changes }) => ({ branch, syncStatus, changes: [...changes] }));
  }

  /** @inheritdoc */
  async history(projectId: ProjectId, actorId: UserId, query: ProjectGitHistoryQuery): Promise<Result<ProjectGitHistoryPage, DomainError>> {
    return this.answer('history', projectId, actorId, ({ commits }) => {
      const matching = commits.filter(({ files }) => query.path === null || files.some(({ path }) => path === query.path));
      const start = query.cursor === null ? 0 : Number(query.cursor);
      const page = matching.slice(start, start + query.limit);
      const next = start + query.limit < matching.length ? String(start + query.limit) : null;
      return { commits: page.map(({ hash, message, authorName, authoredAt }) => ({ hash, message, authorName, authoredAt })), next };
    });
  }

  /** @inheritdoc */
  async changedFiles(projectId: ProjectId, actorId: UserId, commit: string): Promise<Result<readonly ProjectGitChangedFile[], DomainError>> {
    return this.answer('changedFiles', projectId, actorId, ({ commits }) => commits.find(({ hash }) => hash === commit)?.files ?? []);
  }

  /** @inheritdoc */
  async diff(projectId: ProjectId, actorId: UserId, query: ProjectGitDiffQuery): Promise<Result<string, DomainError>> {
    return this.answer('diff', projectId, actorId, ({ diffs }) =>
      query.path === null
        ? [...diffs.entries()].toSorted(([a], [b]) => (a < b ? -1 : 1)).map(([, text]) => text).join('')
        : (diffs.get(query.path) ?? ''),
    );
  }

  /** @inheritdoc */
  async outgoing(projectId: ProjectId, actorId: UserId): Promise<Result<ProjectGitOutgoing, DomainError>> {
    return this.answer('outgoing', projectId, actorId, ({ commits, unpushed }) => {
      const sent = commits.slice(0, unpushed);
      return { commits: sent, paths: [...new Set(sent.flatMap(({ files }) => files.map(({ path }) => path)))] };
    });
  }

  /** @inheritdoc */
  async commit(
    projectId: ProjectId,
    actorId: UserId,
    input: { readonly message: string; readonly paths: readonly string[] },
  ): Promise<Result<ProjectGitCommit, DomainError>> {
    return this.answer('commit', projectId, actorId, (repository) => {
      this.sequence += 1;
      const commit: FakeCommit = {
        hash: this.sequence.toString(16).padStart(40, '0'),
        message: input.message,
        authorName: actorId.value,
        authoredAt: new Date('2026-12-10T10:00:00Z'),
        files: input.paths.map((path) => ({ path, previousPath: null })),
      };
      repository.commits.unshift(commit);
      repository.unpushed += 1;
      repository.changes = repository.changes.filter(({ path }) => !input.paths.includes(path));
      return commit;
    });
  }

  /** Records the call and answers from the project's repository. */
  private answer<T>(method: keyof ProjectGitAccess, projectId: ProjectId, actorId: UserId, read: (repository: FakeRepository) => T): Result<T, DomainError> {
    this.calls.push({ method, projectId: projectId.value, actorId: actorId.value });
    if (this.failure !== null) return { success: false, error: this.failure };
    const repository = this.repositories.get(projectId.value);
    if (repository === undefined) return { success: false, error: new RepositoryNotConnectedError() };
    return { success: true, value: read(repository) };
  }
}
