import { ProjectId } from '../../value-objects/ids/project-id';
import { UserId } from '../../value-objects/ids/user-id';
import { Email } from '../../value-objects/identity/email';
import { toRepositoryRelativePath } from '../../value-objects/files/repository-path';
import { GitRepositoryRepository } from '../../ports/project/git-repository.repository';
import { GitReadPort } from '../../ports/git/git-command-runner';
import { UserRepository } from '../../ports/user/user.repository';
import { DomainError } from '../../errors/domain-error';
import { RepositoryNotConnectedError } from '../../errors/git/repository-not-connected';
import { ValidationError } from '../../errors/common/validation-error';
import { GitCommandFailedError } from '../../errors/git/git-command-failed';
import { HistoryCursor } from '../../value-objects/git/history-cursor';
import { GitLogOptions } from '../../ports/git/git-command-types';
import { Logger } from '../../ports/observability/logger';
import { Result } from '../../types/result';

/** How many commits a history page holds when the caller asks for no particular size. */
export const HISTORY_PAGE_SIZE_DEFAULT = 50;

/**
 * The most commits one history page may hold, whatever the caller asks for. Bounds the worker's
 * captured `git log` output, the per-page author lookups and the response size.
 */
export const HISTORY_PAGE_SIZE_MAX = 200;

/** The longest message or author filter text accepted, in UTF-16 code units. */
export const HISTORY_FILTER_MAX_LENGTH = 200;

/**
 * Control characters, including NUL and line breaks. Git cannot take a NUL in an argument at all,
 * and reads a line break in a `--grep` pattern as two patterns, so neither is a meaningful filter.
 */
const CONTROL_CHARACTER = /\p{Cc}/u;

/** Everything `GetHistoryUseCase.execute` needs to read a project's (or a single file's) commit history. */
export interface GetHistoryInput {
  /** The project whose history to read. */
  readonly projectId: ProjectId;
  /**
   * When given, restricts the history to the commits that touched this single file — repository-relative
   * or in the file tree's leading-slash form; both are canonicalised before git sees them.
   */
  readonly path?: string;
  /**
   * The page size. Defaults to {@link HISTORY_PAGE_SIZE_DEFAULT} and is capped at
   * {@link HISTORY_PAGE_SIZE_MAX}; anything that is not a positive integer is refused.
   */
  readonly limit?: number;
  /**
   * The opaque `nextCursor` a previous page returned, to read the page after it. Absent for the
   * first page. The caller must repeat the same `path` and filters it used for the earlier pages.
   */
  readonly cursor?: string;
  /** Keeps only commits whose message contains this text (literal, case-insensitive). Blank means no filter. */
  readonly messageFilter?: string;
  /** Keeps only commits whose author name or email contains this text (literal, case-insensitive). Blank means no filter. */
  readonly authorFilter?: string;
}

/**
 * One commit in a project's (or a single file's) history, with its git author email already
 * resolved to a platform user where possible. Mirrors the shape of the wire-level `CommitDto` —
 * `authorUserId` is absent/undefined for an author email that maps to no platform user (for
 * example, imported history authored outside the platform).
 */
export interface HistoryCommit {
  /** The commit hash. */
  readonly hash: string;
  /** The commit message. */
  readonly message: string;
  /** The platform user the commit's author email resolved to, or undefined when unmapped. */
  readonly authorUserId?: UserId;
  /**
   * The author name git recorded (empty when it carries none) — what names an author who maps to
   * no platform user.
   */
  readonly authorName: string;
  /** When the commit was authored. */
  readonly authoredAt: Date;
}

/** What `GetHistoryUseCase.execute` returns on success. */
export interface GetHistoryResult {
  /** The matching commits, newest first — the same ordering `GitCommandRunner.log` returns. */
  readonly commits: readonly HistoryCommit[];
  /** The opaque token that reads the next page, or null when this page is the last. */
  readonly nextCursor: string | null;
}

/**
 * Reads a project's commit history (or, with `path`, a single file's history), resolving each
 * commit's raw git author email to a platform `UserId` where one exists.
 *
 * Read-only and lock-free — this is a local git-log read, not a mutating git action, so it
 * takes no single-flight guard and enforces no role beyond what the calling route requires.
 */
export class GetHistoryUseCase {
  /**
   * @param gitRepositoryRepo - Loads the project's repository link.
   * @param commandRunner - Reads the project's (or a single file's) commit history.
   * @param userRepo - Resolves a commit author's email to a platform user, when one exists.
   * @param logger - Optional sink for best-effort diagnostics.
   */
  constructor(
    private readonly gitRepositoryRepo: GitRepositoryRepository,
    private readonly commandRunner: GitReadPort,
    private readonly userRepo: UserRepository,
    private readonly logger?: Logger,
  ) {}

  /**
   * Reads one page of the commit history for `input.projectId`, optionally scoped to `input.path`
   * and narrowed by the message/author filters.
   *
   * The runner is asked for one commit more than the page holds: its presence is how the use case
   * knows another page follows, without counting the history. The next cursor is pinned to the
   * commit the walk started from, so commits made while the user scrolls never shift or repeat
   * later pages.
   *
   * @param input - The project, page position and narrowing of the history to read.
   * @returns The page's commits, newest first, and the cursor for the next page (null on the last
   *   page); a {@link ValidationError} when the path is empty or climbs out of the repository, the
   *   page size is not a positive integer, the cursor is malformed, or a filter is too long or holds
   *   a control character; a {@link RepositoryNotConnectedError} when the project has no repository
   *   link; or the `GitCommandFailedError` the history read itself fails with.
   */
  async execute(input: GetHistoryInput): Promise<Result<GetHistoryResult, DomainError>> {
    const path = input.path === undefined ? undefined : toRepositoryRelativePath(input.path);
    if (path === null) {
      return { success: false, error: new ValidationError('The file path is not a repository-relative path.') };
    }

    const pageSize = input.limit ?? HISTORY_PAGE_SIZE_DEFAULT;
    if (!Number.isInteger(pageSize) || pageSize < 1) {
      return { success: false, error: new ValidationError('The history page size must be a positive integer.') };
    }
    const limit = Math.min(pageSize, HISTORY_PAGE_SIZE_MAX);

    const cursor = input.cursor === undefined ? undefined : HistoryCursor.parse(input.cursor);
    if (cursor === null) {
      return { success: false, error: new ValidationError('The history cursor is not valid.') };
    }

    const messageFilter = normaliseHistoryFilter(input.messageFilter);
    const authorFilter = normaliseHistoryFilter(input.authorFilter);
    if (messageFilter === null || authorFilter === null) {
      return { success: false, error: new ValidationError('The history filter is not valid.') };
    }

    const repository = await this.gitRepositoryRepo.findByProjectId(input.projectId);
    if (repository === null) {
      return { success: false, error: new RepositoryNotConnectedError() };
    }

    const skip = cursor?.offset ?? 0;
    const options: GitLogOptions = {
      limit: limit + 1,
      skip,
      ...(path === undefined ? {} : { path }),
      ...(cursor === undefined ? {} : { anchor: cursor.anchor }),
      ...(messageFilter === undefined ? {} : { messageFilter }),
      ...(authorFilter === undefined ? {} : { authorFilter }),
    };
    const logResult = await this.commandRunner.log(input.projectId, options);
    if (!logResult.success) return logResult;

    const { anchor } = logResult.value;
    const hasMore = logResult.value.entries.length > limit;
    const entries = logResult.value.entries.slice(0, limit);

    let nextCursor: string | null = null;
    if (hasMore) {
      const next = anchor === null ? null : toCursorOrNull(anchor, skip + limit);
      if (next === null) {
        this.logger?.warn('The history read reported an anchor no cursor can carry', { anchor });
        return { success: false, error: new GitCommandFailedError('The project history could not be paged.') };
      }
      nextCursor = next.value;
    }

    const authorUserIdByEmail = new Map<string, UserId | undefined>();
    for (const commit of entries) {
      if (authorUserIdByEmail.has(commit.authorEmail)) continue;
      authorUserIdByEmail.set(commit.authorEmail, await this.resolveAuthor(commit.authorEmail));
    }

    const commits: HistoryCommit[] = entries.map((commit) => ({
      hash: commit.hash,
      message: commit.message,
      authorUserId: authorUserIdByEmail.get(commit.authorEmail),
      authorName: commit.authorName,
      authoredAt: commit.authoredAt,
    }));

    return { success: true, value: { commits, nextCursor } };
  }

  /**
   * Resolves a single commit author email to a platform `UserId`, or undefined when it maps to no
   * user or is not a well-formed email — a single odd author email (e.g. imported history) never
   * fails the whole history read.
   */
  private async resolveAuthor(authorEmail: string): Promise<UserId | undefined> {
    try {
      const email = Email.create(authorEmail);
      const user = await this.userRepo.findByEmail(email);
      return user?.id;
    } catch (error) {
      this.logger?.warn('Could not resolve commit author email to a platform user', { error, authorEmail });
      return undefined;
    }
  }
}

/**
 * Trims a history message/author filter and maps blank to "no filter". Exported so a delivery
 * layer can refuse a bad filter with the same rule before it reaches the git worker.
 *
 * @param raw - The filter text as received, or undefined.
 * @returns The trimmed filter, undefined for none, or null when it is longer than
 *   {@link HISTORY_FILTER_MAX_LENGTH} or holds a control character.
 */
export function normaliseHistoryFilter(raw: string | undefined): string | undefined | null {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  if (trimmed.length > HISTORY_FILTER_MAX_LENGTH || CONTROL_CHARACTER.test(trimmed)) return null;
  return trimmed;
}

/**
 * Builds a cursor without throwing — an anchor in an unexpected shape becomes null.
 *
 * @param anchor - The commit hash the walk started from, as the runner reported it.
 * @param offset - How many matching commits the next page starts after.
 * @returns The cursor, or null when the parts cannot form one.
 */
function toCursorOrNull(anchor: string, offset: number): HistoryCursor | null {
  try {
    return HistoryCursor.create(anchor, offset);
  } catch {
    return null;
  }
}
