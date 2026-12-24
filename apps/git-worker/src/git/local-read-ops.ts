import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, lstat, mkdtemp, readFile, readlink, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  fitsEditableTextSize,
  isBinaryFormatPath,
  projectFileKind,
  AuthenticationFailedError,
  GitCommandFailedError,
  LandingUnfinishedError,
  RepositoryUnreachableError,
  WorkingTreeMissingError,
  type ConflictStageStore,
  type ConflictUndoSnapshot,
  type GitBehindAhead,
  type GitBlameLine,
  type GitDiffInput,
  type GitDiffResult,
  type GitContentState,
  type GitDiscardInput,
  type GitLogOptions,
  type GitLogPage,
  type GitMergeFileChange,
  type GitPreviewPullInput,
  type GitPreviewPullResult,
  type GitPreviewPushInput,
  type GitPreviewPushResult,
  type GitStatusOptions,
  type GitWorkingTreeStatus,
  type ProjectId,
  type Result,
} from '@asciidocollab/domain';
import { type HostAddressResolver } from './egress-allowlist.js';
import { RemoteEgressGuard } from './remote-egress-guard.js';
import {
  literalPathspecBatches,
  literalPathspecs,
  locateIndexFile,
  readRevParseAnswer,
  readUnbornBranch,
  staysInsideWorkingTree,
  toEgressRefusal,
  toFetchFailure,
} from './git-command-helpers.js';
import { guessMimeType } from './guess-mime-type.js';
import { mapBounded } from './map-bounded.js';
import {
  LOG_FORMAT,
  parseBlameOutput,
  parseLogOutput,
  parseIgnoredStatus,
  parseNameOnlyOutput,
  parsePorcelainStatus,
  pairWorkingTreeRenames,
} from './output-parsers.js';
import { rollBack, type OperationContext } from './operation-landing.js';
import { recordDiscard } from './recorded-discard.js';
import { runGitCommand, runGitCommandForBytes, runNoIndexDiff } from './run-git-command.js';
import { PROJECT_CONTENT_PATHSPECS, resolveWorkingTreePath } from './working-tree.js';
import { confirmClaim } from '../claim.js';

/** How many untracked paths one `git add --intent-to-add` names, keeping its argument list bounded. */
const INTENT_TO_ADD_BATCH = 500;

/** A full commit hash: 40 hex digits (SHA-1 repositories) or 64 (SHA-256 repositories). */
const FULL_COMMIT_HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * The fixed flags of every history page read, besides the bounds and filters: the NUL-delimited
 * {@link LOG_FORMAT}; and every repository- or user-config setting that could change the output's
 * shape or cost pinned off — `log.follow` (`--follow` rewalks history per rename and cannot be
 * paged consistently), `log.showSignature` (a GPG call per commit, and its text in the stream) and
 * the mailmap (`%ae` must stay the recorded email the platform maps to a user). The output encoding
 * is pinned so a repository-level `i18n.logOutputEncoding` cannot change how the bytes decode, and
 * `--fixed-strings`/`--regexp-ignore-case` make both filter texts case-insensitive literals.
 */
const HISTORY_LOG_FLAGS: readonly string[] = [
  '-z',
  `--format=${LOG_FORMAT}`,
  '--no-follow',
  '--no-show-signature',
  '--no-use-mailmap',
  '--encoding=UTF-8',
  '--fixed-strings',
  '--regexp-ignore-case',
];

/**
 * Whether a count is a non-negative safe integer — the only numbers this adapter will write into a
 * `--max-count=`/`--skip=` flag (so no `NaN`, `Infinity` or exponent form ever reaches git).
 *
 * @param value - The count to check.
 * @returns True when the value is a non-negative safe integer.
 */
function isBoundedCount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

/**
 * The most ignored paths {@link LocalReadOps.getStatus} lists. The listing is informational only,
 * and a folder holding only ignored files is already one entry, so this caps only a pathological
 * tree of individually ignored files — the caller is told the listing was cut off and how many
 * entries there are in all.
 */
const IGNORED_LISTING_LIMIT = 2000;

/** Digests one working-tree entry's bytes (a symbolic link's target text), or null when no file is there. */
async function digestFile(absolute: string): Promise<string | null> {
  const details = await lstat(absolute).catch((error: unknown) => {
    if (isMissingFile(error)) return null;
    throw error;
  });
  if (details === null || details.isDirectory()) return null;
  const hash = createHash('sha256');
  if (details.isSymbolicLink()) return hash.update(`link:${await readlink(absolute)}`).digest('hex');
  for await (const chunk of createReadStream(absolute)) hash.update(chunk);
  return hash.digest('hex');
}

/**
 * What a file about to be discarded holds, when it is text a document could hold; null for a missing
 * file, a binary one, or one too large to be a document, none of which anybody can be typing into.
 */
async function readDiscardedText(absolute: string, projectPath: string): Promise<Buffer | null> {
  if (isBinaryFormatPath(projectPath)) return null;
  const details = await stat(absolute).catch(() => null);
  if (details === null || !details.isFile() || !fitsEditableTextSize(projectPath, details.size)) return null;
  const content = await readFile(absolute).catch(() => null);
  return content !== null && projectFileKind(projectPath, content) === 'document' ? content : null;
}

/** Whether a file-system failure only says that nothing exists at the path. */
function isMissingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');
}

/**
 * Local read-only git operations plus the pull preview: working-tree status, branch divergence,
 * history, diff, blame, the incoming/outgoing change previews, and the working-tree discard. Every
 * operation is a purely local read against the project's own working tree, except {@link LocalReadOps.previewPull},
 * which performs the same authenticated fetch a pull would before reading the incoming range — and
 * so gates on the egress allowlist exactly as the remote operations do.
 */
export class LocalReadOps {
  /**
   * @param storageRoot - Root directory for per-project storage (see {@link resolveWorkingTreePath}).
   * @param allowedHosts - The configured git network egress allowlist (`git.egress.allowedHosts`),
   *   enforced by {@link LocalReadOps.previewPull} before its fetch. Defaults to empty
   *   (deny-by-default) so a caller that omits it can never reach a remote.
   * @param resolveHost - Overrides the DNS resolution {@link LocalReadOps.previewPull} validates a
   *   remote host's address against. Defaults to real DNS resolution; only ever overridden by tests.
   * @param loopbackExemptHosts - Allowlisted hosts permitted to resolve to loopback — a local
   *   development git server only (see `assertRemoteHostAllowed`). Empty by default.
   * @param egressGuard - The egress decision shared with the remote ops; built from the three egress
   *   parameters above (user-named Data Center servers off) when omitted.
   * @param conflictStageStore - Where {@link LocalReadOps.discardChanges} records what it is about to do,
   *   so that a discard that is cut short can be finished. Without one nothing is recorded.
   */
  constructor(
    private readonly storageRoot: string,
    allowedHosts: readonly string[],
    resolveHost: HostAddressResolver | undefined,
    loopbackExemptHosts: readonly string[] = [],
    egressGuard?: RemoteEgressGuard,
    private readonly conflictStageStore?: ConflictStageStore,
  ) {
    this.egressGuard = egressGuard ?? new RemoteEgressGuard({ allowedHosts, resolveHost, loopbackExemptHosts });
  }

  private readonly egressGuard: RemoteEgressGuard;

  /**
   * Reads the working tree's current branch and its pending (uncommitted) changes via
   * `git status --porcelain=v2 -z --branch --find-renames --untracked-files=all`, with
   * `status.renames=copies` so a copy is reported as one (`git status` has no flag for that).
   * `-z` keeps every path verbatim; `--untracked-files=all` lists a new folder's files one by one,
   * so each can be committed — a bare `newdir/` entry maps to no file. When asked, the ignored
   * paths are listed by a second, separate read (see {@link parseIgnoredStatus}).
   *
   * @param projectId - The project whose working tree to inspect.
   * @param options - Optional extras; `includeIgnored` also lists the ignored paths.
   * @returns The current branch and pending changes; a `WorkingTreeMissingError` when the project
   *   has no repository on this worker at all (a connection that predates attaching, or lost
   *   storage — it must be re-attached), or a `GitCommandFailedError` when the working tree cannot
   *   be read.
   */
  async getStatus(
    projectId: ProjectId,
    options?: GitStatusOptions,
  ): Promise<Result<GitWorkingTreeStatus, GitCommandFailedError | WorkingTreeMissingError>> {
    const cwd = resolveWorkingTreePath(this.storageRoot, projectId);
    // Checked rather than inferred from git's failure: git would walk up from a directory with no
    // `.git` and fail with text only, which a missing tree and a corrupt one would share.
    const hasRepository = await stat(path.join(cwd, '.git')).then(() => true, () => false);
    if (!hasRepository) return { success: false, error: new WorkingTreeMissingError() };

    let stdout: string;
    let ignoredStdout: string | null = null;
    try {
      const result = await runGitCommand(cwd, {
        command: 'status',
        flags: ['--porcelain=v2', '-z', '--branch', '--find-renames', '--untracked-files=all'],
        config: ['status.renames=copies'],
        // The platform's internal files never count as project changes, whatever the repository's
        // own .gitignore says: an imported repository's .gitignore does not know about them.
        positionals: PROJECT_CONTENT_PATHSPECS,
      });
      stdout = result.stdout;
      if (options?.includeIgnored === true) {
        const ignored = await runGitCommand(cwd, {
          command: 'status',
          flags: ['--porcelain=v2', '-z', '--no-renames', '--ignored=traditional', '--untracked-files=normal'],
          // The platform's internal files are no business of the project's, ignored or not.
          positionals: PROJECT_CONTENT_PATHSPECS,
        });
        ignoredStdout = ignored.stdout;
      }
    } catch {
      // runGitCommand's only failure mode is a GitProcessError (spawn failure or non-zero exit,
      // e.g. the working tree does not exist yet) — never surfaced with raw process output, per
      // the domain error's contract.
      return {
        success: false,
        error: new GitCommandFailedError('Could not read the project working tree status.'),
      };
    }

    const plainStatus = parsePorcelainStatus(stdout);
    if (!plainStatus) {
      return {
        success: false,
        error: new GitCommandFailedError('Could not read the project working tree status.'),
      };
    }
    const status = await this.withWorkingTreeRenames(cwd, plainStatus);
    if (ignoredStdout === null) return { success: true, value: status };
    return { success: true, value: { ...status, ignored: parseIgnoredStatus(ignoredStdout, IGNORED_LISTING_LIMIT) } };
  }

  /**
   * Re-reads the status against a throwaway copy of the index in which every untracked file is
   * marked intent-to-add, and folds the renames git then detects back into `status`.
   *
   * The project file tree moves a file on disk, not through `git mv`: git sees the old path as an
   * unstaged deletion and the new one as untracked, and `git status` never pairs an untracked file
   * with anything — rename detection only runs between paths the index knows. Intent-to-add makes
   * the new paths known (without staging their content) so git's own similarity detection pairs
   * them, edits after the move included. The copy is what makes this a pure read: the real index is
   * never written. Best-effort — if the second read fails, the plain status stands.
   */
  private async withWorkingTreeRenames(cwd: string, status: GitWorkingTreeStatus): Promise<GitWorkingTreeStatus> {
    const untracked = status.changes.filter((change) => change.state === 'untracked').map((change) => change.path);
    const anyDeleted = status.changes.some((change) => change.state === 'unstaged' && change.changeType === 'removed');
    if (untracked.length === 0 || !anyDeleted) return status;

    let scratch: string | undefined;
    try {
      scratch = await mkdtemp(path.join(tmpdir(), 'git-worker-status-index-'));
      const indexFile = path.join(scratch, 'index');
      await copyFile(await locateIndexFile(cwd), indexFile);
      // Named one by one, never as `.`: a directory pathspec would also stage every deletion into
      // the scratch index, and a staged deletion no longer pairs with a worktree addition. Batched
      // so a tree with very many new files never outgrows the argument list. `:(literal)` so a file
      // named with glob characters names only itself.
      for (let start = 0; start < untracked.length; start += INTENT_TO_ADD_BATCH) {
        await runGitCommand(cwd, {
          command: 'add',
          flags: ['--intent-to-add'],
          positionals: untracked
            .slice(start, start + INTENT_TO_ADD_BATCH)
            .map((untrackedPath) => `:(literal)${untrackedPath}`),
          indexFile,
        });
      }
      const result = await runGitCommand(cwd, {
        command: 'status',
        flags: ['--porcelain=v2', '-z', '--branch', '--find-renames', '--untracked-files=all'],
        config: ['status.renames=true'],
        positionals: PROJECT_CONTENT_PATHSPECS,
        indexFile,
      });
      const withIntentToAdd = parsePorcelainStatus(result.stdout);
      return withIntentToAdd ? pairWorkingTreeRenames(status, withIntentToAdd) : status;
    } catch {
      return status;
    } finally {
      if (scratch !== undefined) await rm(scratch, { recursive: true, force: true });
    }
  }

  /**
   * Compares a local branch against its already-fetched remote-tracking ref with a single
   * `git rev-list --count --left-right <branch>...refs/remotes/origin/<branch>` — a purely local
   * comparison, no network. The `<local>...<remote>` order makes the left count the commits the
   * local branch has that the remote lacks (`ahead`) and the right count the reverse (`behind`).
   * The explicit `refs/remotes/origin/<branch>` ref is used rather than `@{u}`, so no configured
   * upstream is required.
   *
   * A branch with no `refs/remotes/origin/<branch>` (created locally and never pushed) is reported
   * as unpublished rather than failing: `behind` is 0 and `ahead` counts the commits no
   * `origin` remote-tracking ref contains (`git rev-list --count --not --remotes=origin --not
   * <branch>` — the second `--not` restores `<branch>` itself to a positive revision), which is what
   * a first push would publish.
   *
   * @param projectId - The project whose working tree to compare.
   * @param branch - The local branch to compare against its remote-tracking ref.
   * @returns The `{ behind, ahead, published }` standing; a `GitCommandFailedError` when an
   *   underlying command fails (for example, the working tree or branch is missing) or its output is
   *   unparseable.
   */
  async getBehindAhead(projectId: ProjectId, branch: string): Promise<Result<GitBehindAhead, GitCommandFailedError>> {
    const cwd = resolveWorkingTreePath(this.storageRoot, projectId);
    const failure: Result<GitBehindAhead, GitCommandFailedError> = {
      success: false,
      error: new GitCommandFailedError('The branch divergence from its remote could not be determined.'),
    };
    const trackingReference = `refs/remotes/origin/${branch}`;

    try {
      // `for-each-ref` matches a pattern as a ref-path PREFIX too (`origin/a` would list
      // `origin/a/b`), so publication is decided by an exact match on the listed names.
      const listed = await runGitCommand(cwd, {
        command: 'for-each-ref',
        flags: ['--format=%(refname)'],
        positionals: [trackingReference],
      });
      const published = listed.stdout.split('\n').includes(trackingReference);

      if (!published) {
        // The current branch before its first commit: nothing to push and nothing published yet.
        // Any other branch that does not resolve is still a failure below.
        if ((await readUnbornBranch(cwd)) === branch) {
          return { success: true, value: { behind: 0, ahead: 0, published: false } };
        }
        const { stdout } = await runGitCommand(cwd, {
          command: 'rev-list',
          flags: ['--count', '--not', '--remotes=origin', '--not'],
          // `--` ends the revisions, so a project file at the same path cannot make them ambiguous.
          positionals: [`refs/heads/${branch}`, '--'],
        });
        const ahead = Number.parseInt(stdout.trim(), 10);
        if (Number.isNaN(ahead)) return failure;
        return { success: true, value: { behind: 0, ahead, published: false } };
      }

      const { stdout } = await runGitCommand(cwd, {
        command: 'rev-list',
        flags: ['--count', '--left-right'],
        positionals: [`refs/heads/${branch}...${trackingReference}`, '--'],
      });
      const [leftText, rightText] = stdout.trim().split(/\s+/);
      const ahead = Number.parseInt(leftText, 10);
      const behind = Number.parseInt(rightText, 10);
      if (Number.isNaN(ahead) || Number.isNaN(behind)) return failure;
      return { success: true, value: { behind, ahead, published: true } };
    } catch {
      return failure;
    }
  }

  /**
   * Previews what a fetch-then-merge pull would bring in, without changing anything beyond the
   * remote-tracking ref a fetch itself already updates: runs the identical fetch a pull performs
   * (same explicit refspec, same out-of-band `GIT_ASKPASS` credential), then reads the commits and
   * touched paths between the local branch and that freshly-fetched ref via
   * `git log -z --format=<LOG_FORMAT> HEAD..refs/remotes/origin/<branch>` and
   * `git diff --name-only -z HEAD..refs/remotes/origin/<branch>`. Never merges, commits, or flushes
   * anything — a LIVE network read, not a mutation.
   *
   * @param projectId - The project whose incoming changes to preview.
   * @param input - The remote URL, the plaintext token to authenticate with, and the branch to preview.
   * @returns The incoming commits (newest first) and the paths they touch; a
   *   `RepositoryUnreachableError`/`AuthenticationFailedError` on the same terms as a fetch, or
   *   a `GitCommandFailedError` for any other failure.
   */
  async previewPull(
    projectId: ProjectId,
    input: GitPreviewPullInput,
  ): Promise<
    Result<GitPreviewPullResult, RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError>
  > {
    const cwd = resolveWorkingTreePath(this.storageRoot, projectId);

    let pin: readonly string[];
    try {
      const admitted = await this.egressGuard.admitGitRemote(input.remoteUrl, input.serverUrl);
      pin = admitted.config;
    } catch (error) {
      return { success: false, error: toEgressRefusal(error) };
    }

    try {
      await runGitCommand(cwd, {
        command: 'fetch',
        transfer: true,
        positionals: [input.remoteUrl, `+refs/heads/${input.branch}:refs/remotes/origin/${input.branch}`],
        config: pin,
        credential: { username: input.username, token: input.token },
      });
    } catch (error) {
      return { success: false, error: toFetchFailure(error) };
    }

    const range = `HEAD..refs/remotes/origin/${input.branch}`;
    try {
      const { stdout: logStdout } = await runGitCommand(cwd, {
        command: 'log',
        flags: ['-z', `--format=${LOG_FORMAT}`],
        positionals: [range, '--'],
      });
      const { stdout: diffStdout } = await runGitCommand(cwd, {
        command: 'diff',
        flags: ['--name-only', '-z'],
        positionals: [range, '--'],
      });
      return {
        success: true,
        value: { incoming: parseLogOutput(logStdout), changedPaths: parseNameOnlyOutput(diffStdout) },
      };
    } catch {
      return { success: false, error: new GitCommandFailedError('The incoming changes could not be previewed.') };
    }
  }

  /**
   * Previews what a push would send out, without changing anything: reads the commits and touched
   * paths between the already-fetched `refs/remotes/origin/<branch>` and the local branch via
   * `git log -z --format=<LOG_FORMAT> refs/remotes/origin/<branch>..HEAD` and
   * `git diff --name-only -z refs/remotes/origin/<branch>..HEAD`. Purely local — no network, no
   * credential; a caller wanting a fresh comparison against the remote should fetch first.
   *
   * When the branch has no remote-tracking ref yet (created here and never pushed), the preview holds
   * the commits no `origin` remote-tracking ref contains and the paths they touch, which is what a
   * first push would publish; it is empty for a branch without a commit.
   *
   * @param projectId - The project whose outgoing changes to preview.
   * @param input - The branch to preview.
   * @returns The outgoing commits (newest first) and the paths they touch; a `GitCommandFailedError`
   *   when the underlying git command fails for a reason other than a missing remote-tracking ref.
   */
  async previewPush(
    projectId: ProjectId,
    input: GitPreviewPushInput,
  ): Promise<Result<GitPreviewPushResult, GitCommandFailedError>> {
    const cwd = resolveWorkingTreePath(this.storageRoot, projectId);
    const remoteReference = `refs/remotes/origin/${input.branch}`;

    const hasRemoteTrackingReference = await runGitCommand(cwd, {
      command: 'rev-parse',
      flags: ['--verify', '-q'],
      positionals: [remoteReference],
    })
      .then(() => true)
      .catch(() => false);
    if (!hasRemoteTrackingReference) return this.previewFirstPush(cwd);

    const range = `${remoteReference}..HEAD`;
    try {
      const { stdout: logStdout } = await runGitCommand(cwd, {
        command: 'log',
        flags: ['-z', `--format=${LOG_FORMAT}`],
        positionals: [range, '--'],
      });
      const { stdout: diffStdout } = await runGitCommand(cwd, {
        command: 'diff',
        flags: ['--name-only', '-z'],
        positionals: [range, '--'],
      });
      return {
        success: true,
        value: { outgoing: parseLogOutput(logStdout), changedPaths: parseNameOnlyOutput(diffStdout) },
      };
    } catch {
      return { success: false, error: new GitCommandFailedError('The outgoing changes could not be previewed.') };
    }
  }

  /**
   * Previews the first push of the current branch: every commit no `origin` remote-tracking ref
   * contains. The second `--not` restores `HEAD` itself to a positive revision.
   *
   * @param cwd - The project's working tree.
   * @returns The commits (newest first) and the paths they touch; a `GitCommandFailedError` when git
   *   cannot list them.
   */
  private async previewFirstPush(cwd: string): Promise<Result<GitPreviewPushResult, GitCommandFailedError>> {
    const onNoRemoteBranch = ['--not', '--remotes=origin', '--not'];
    try {
      if ((await readUnbornBranch(cwd)) !== null) return { success: true, value: { outgoing: [], changedPaths: [] } };
      const log = await runGitCommand(cwd, {
        command: 'log',
        flags: ['-z', `--format=${LOG_FORMAT}`, ...onNoRemoteBranch],
        positionals: ['HEAD', '--'],
      });
      const paths = await runGitCommand(cwd, {
        command: 'log',
        flags: ['-z', '--format=', '--name-only', ...onNoRemoteBranch],
        positionals: ['HEAD', '--'],
      });
      const changedPaths = [...new Set(parseNameOnlyOutput(paths.stdout))].toSorted();
      return { success: true, value: { outgoing: parseLogOutput(log.stdout), changedPaths } };
    } catch {
      return { success: false, error: new GitCommandFailedError('The outgoing changes could not be previewed.') };
    }
  }

  /**
   * Reads one page of a project's commit history with a single bounded walk, `git log -z
   * --format=<LOG_FORMAT> <HISTORY_LOG_FLAGS> --max-count=<limit> [--skip=<skip>]
   * [--grep=<message>] [--author=<author>] --end-of-options <anchor> [-- <path>]`.
   *
   * Newest first, git's own default order. Touches no network. The walk starts from `anchor`
   * rather than `HEAD` so that every page of one listing walks the same graph: for a first page
   * the adapter resolves `HEAD` once (`rev-parse --verify -q HEAD^{commit}`) and reports it back.
   * Git streams the walk and stops after `skip + limit` matching commits; nothing here (or in the
   * parse) grows with the history's length, and no per-commit follow-up git call is made.
   *
   * Caller-influenced values never reach git as an option: the anchor must be a full commit hash
   * and, with the path, sits after `--end-of-options`; the numeric bounds are validated integers;
   * the two filter texts are each bound to their own option in one argv element (`--grep=<text>`),
   * where git takes everything after the `=` as the pattern, and `--fixed-strings` makes that
   * pattern a literal.
   *
   * An unborn `HEAD` is distinguished from a broken working tree by `rev-parse
   * --is-inside-work-tree`: the former is an empty page with a null anchor, the latter a failure.
   *
   * @param projectId - The project whose history to read.
   * @param options - Which page to read and how to narrow it.
   * @returns The page; a `GitCommandFailedError` (generic message) when the working tree is not a
   *   repository, the bounds or anchor are malformed, the anchor names no commit, or `git log`
   *   fails.
   */
  async log(projectId: ProjectId, options: GitLogOptions): Promise<Result<GitLogPage, GitCommandFailedError>> {
    const cwd = resolveWorkingTreePath(this.storageRoot, projectId);
    const failure: Result<GitLogPage, GitCommandFailedError> = {
      success: false,
      error: new GitCommandFailedError('The project history could not be read.'),
    };

    const skip = options.skip ?? 0;
    if (!isBoundedCount(options.limit) || options.limit < 1 || !isBoundedCount(skip)) return failure;

    let anchor = options.anchor;
    if (anchor === undefined) {
      const head = await runGitCommand(cwd, { command: 'rev-parse', flags: ['--verify', '-q', 'HEAD^{commit}'] })
        .then(({ stdout }) => stdout.trim())
        .catch(() => null);
      if (head === null) {
        const isValidRepository = await runGitCommand(cwd, { command: 'rev-parse', flags: ['--is-inside-work-tree'] })
          .then(() => true)
          .catch(() => false);
        return isValidRepository ? { success: true, value: { entries: [], anchor: null } } : failure;
      }
      anchor = head;
    }
    if (!FULL_COMMIT_HASH.test(anchor)) return failure;

    const flags = [...HISTORY_LOG_FLAGS, `--max-count=${options.limit}`];
    if (skip > 0) flags.push(`--skip=${skip}`);
    if (options.messageFilter !== undefined) flags.push(`--grep=${options.messageFilter}`);
    if (options.authorFilter !== undefined) flags.push(`--author=${options.authorFilter}`);

    try {
      const { stdout } = await runGitCommand(cwd, {
        command: 'log',
        flags,
        positionals: [anchor, '--', ...literalPathspecs(options.path)],
      });
      return { success: true, value: { entries: parseLogOutput(stdout), anchor } };
    } catch {
      return failure;
    }
  }

  /**
   * Produces a unified diff. Touches no network — a purely local read.
   *
   * - **Commit-vs-commit** (`input.from` and `input.to` both set): `git diff <from> <to> [-- <path>]`.
   * - **Uncommitted, no live override**: `git diff HEAD [-- <path>]`.
   * - **Uncommitted with `input.currentContent`** (the working-tree copy is stale — an open editor's
   *   live text is authoritative instead): {@link LocalReadOps.diffLiveContentOverride} diffs HEAD's
   *   blob of that one path against the supplied live text directly, never reading the stale on-disk
   *   copy.
   *
   * `from`/`to`/`path` are always POSITIONALS after `--end-of-options` (never interpolated into a
   * flag).
   *
   * @param projectId - The project whose working tree (and/or history) to diff.
   * @param input - What to diff — two commits, or the uncommitted working changes, optionally
   *   scoped to one file, optionally overriding that file's content with live text.
   * @returns The unified diff text (empty when there is no difference); a `GitCommandFailedError`
   *   (generic message) when the underlying git command fails.
   */
  async diff(projectId: ProjectId, input: GitDiffInput): Promise<Result<GitDiffResult, GitCommandFailedError>> {
    const cwd = resolveWorkingTreePath(this.storageRoot, projectId);

    try {
      if (input.currentContent) {
        return await this.diffLiveContentOverride(cwd, input.currentContent);
      }

      if (input.from !== undefined && input.to !== undefined) {
        const positionals = [input.from, input.to, '--', ...literalPathspecs(input.path)];
        const { stdout } = await runGitCommand(cwd, { command: 'diff', positionals });
        return { success: true, value: { unified: stdout } };
      }

      // Without the `--`, git refuses to guess whether a project file named `HEAD` is meant.
      const positionals = ['HEAD', '--', ...literalPathspecs(input.path)];
      const { stdout } = await runGitCommand(cwd, { command: 'diff', positionals });
      return { success: true, value: { unified: stdout } };
    } catch {
      return { success: false, error: new GitCommandFailedError('The diff could not be produced.') };
    }
  }

  /**
   * Diffs HEAD's blob of `currentContent.path` against the supplied live text — the live-editor
   * override an open editor's stale working-tree copy must never leak into: HEAD's blob is written
   * to one scratch temp file, the live text to a second, and `git diff --no-index` compares the two
   * (see {@link runNoIndexDiff}). `git show
   * HEAD:<path>` failing (the path did not exist at HEAD yet) is tolerated — the base is treated as
   * empty, so a brand-new file's live content still diffs cleanly against nothing.
   *
   * Both scratch files live under `tmpdir()` (never inside the working tree) and are always removed
   * in a `finally`, regardless of outcome.
   *
   * @param cwd - The project's working tree (read only for HEAD's blob; never written to).
   * @param currentContent - The live override: the project-relative path and its current live text.
   * @returns The unified diff between HEAD's blob and the live text; a `GitCommandFailedError`
   *   (generic message) on any other failure.
   */
  private async diffLiveContentOverride(
    cwd: string,
    currentContent: { readonly path: string; readonly content: string },
  ): Promise<Result<GitDiffResult, GitCommandFailedError>> {
    const scratchDirectory = await mkdtemp(path.join(tmpdir(), 'git-worker-diff-live-'));
    try {
      const headBytes = await runGitCommandForBytes(cwd, {
        command: 'show',
        positionals: [`HEAD:${currentContent.path}`],
      }).catch(() => Buffer.alloc(0));

      const baseName = path.basename(currentContent.path) || 'file';
      const headTemporary = path.join(scratchDirectory, `head-${baseName}`);
      const liveTemporary = path.join(scratchDirectory, `live-${baseName}`);
      await writeFile(headTemporary, headBytes);
      await writeFile(liveTemporary, currentContent.content, 'utf8');

      const unified = await runNoIndexDiff(headTemporary, liveTemporary);
      return { success: true, value: { unified } };
    } catch {
      return { success: false, error: new GitCommandFailedError('The diff could not be produced.') };
    } finally {
      await rm(scratchDirectory, { recursive: true, force: true });
    }
  }

  /**
   * Reads per-line authorship for a single project-relative file via `git blame --line-porcelain
   * [<ref>] -- <path>`, parsed by {@link parseBlameOutput}. Touches no network — a purely local read.
   *
   * `ref` (when set) and `path` are always POSITIONALS after `--end-of-options`.
   *
   * @param projectId - The project whose file to blame.
   * @param input - The project-relative file path, and the optional commit to blame it as of.
   * @returns Every line's authorship, in file order; a `GitCommandFailedError` (generic message)
   *   when the underlying git command fails (for example, the path does not exist at the given
   *   ref).
   */
  async blame(
    projectId: ProjectId,
    input: { readonly path: string; readonly ref?: string },
  ): Promise<Result<GitBlameLine[], GitCommandFailedError>> {
    const cwd = resolveWorkingTreePath(this.storageRoot, projectId);

    try {
      const { stdout } = await runGitCommand(cwd, {
        command: 'blame',
        flags: ['--line-porcelain'],
        positionals: input.ref ? [input.ref, '--', input.path] : ['--', input.path],
      });
      return { success: true, value: parseBlameOutput(stdout) };
    } catch {
      return { success: false, error: new GitCommandFailedError('The file could not be blamed.') };
    }
  }

  /**
   * Restores the given files in the working tree — dropping their uncommitted changes back to
   * `HEAD`, or, with `input.fromCommit`, to their content at that commit — and returns the resulting
   * change-set. Touches no network — a purely local operation.
   *
   * Every requested path is validated with {@link staysInsideWorkingTree} BEFORE anything else runs
   * — an unsafe path fails the whole discard closed, with nothing touched.
   *
   * The restore target is `input.fromCommit` when given, `HEAD` otherwise. Rather than classifying
   * paths as "tracked"/"untracked" (which a staged-but-never-committed file would answer
   * ambiguously — tracked in the index, yet absent from `HEAD`), each requested path is looked up in
   * one listing of the TARGET's whole tree: a path that exists there is restored; one that does not (a
   * newly-added file when discarding to `HEAD`) is instead unstaged (`git reset -- <path>`, a no-op for
   * an already-untracked path) and deleted from disk, because that is what discarding it means. With
   * `fromCommit` nothing is ever deleted: a path that commit does not have is refused. A target that
   * names no commit fails before anything is touched — its empty listing must never be read as "every
   * file is absent, delete them" — except a `HEAD` that has no commit yet, where that is the truth.
   *
   * The number of `git` processes does not grow with the number of paths: one listing, one `git
   * checkout <target> -- <paths>` (so git applies the restored files atomically) and one `git reset`.
   *
   * The change-set is built directly from each requested path's POST-restore on-disk state — never by
   * diffing commits: a path that now has bytes on disk is a `modified` entry carrying them (and their
   * guessed MIME type); a path that is now absent is a `removed` entry.
   *
   * Given an `operationId`, what is about to happen is recorded first. A failure halfway then puts the
   * files that were already replaced back, and a process that dies leaves what the next one needs.
   *
   * @param projectId - The project whose working tree to restore.
   * @param input - The paths to restore, and, optionally, the commit to restore them from.
   * @returns The resulting change-set on success; a `GitCommandFailedError` when a path is unsafe or
   *   the underlying git command fails; a `LandingUnfinishedError` when only some of the files are
   *   discarded and the operation has to be picked up again.
   */
  async discardChanges(
    projectId: ProjectId,
    input: GitDiscardInput,
  ): Promise<Result<GitMergeFileChange[], GitCommandFailedError>> {
    const cwd = resolveWorkingTreePath(this.storageRoot, projectId);

    for (const requestedPath of input.paths) {
      if (!staysInsideWorkingTree(cwd, requestedPath)) {
        return { success: false, error: new GitCommandFailedError('A path escapes the project working tree.') };
      }
    }

    const targetReference = input.fromCommit ?? 'HEAD';
    let begun: { readonly context: OperationContext; readonly snapshot: ConflictUndoSnapshot } | null = null;

    try {
      const atTarget = await this.listTreeFiles(cwd, input.fromCommit);
      const toRestore = input.paths.filter((requestedPath) => atTarget.has(requestedPath));
      const toRemove = input.paths.filter((requestedPath) => !atTarget.has(requestedPath));
      // Only a discard removes files: those git has no committed version of. A restore that names a file
      // its commit does not have has nothing to bring back, and must not delete the present one instead.
      if (input.fromCommit !== undefined && toRemove.length > 0) {
        return { success: false, error: new GitCommandFailedError('The file does not exist in that commit.') };
      }
      // What is thrown away is exactly this; anything typed into an open document after now is not.
      const discarded = new Map(
        await mapBounded(input.paths, async (requestedPath): Promise<[string, Buffer | null]> => [
          requestedPath,
          await readDiscardedText(path.join(cwd, requestedPath), requestedPath),
        ]),
      );

      if (input.operationId !== undefined) {
        const context = { cwd, operationId: input.operationId, store: this.conflictStageStore };
        const snapshot = await recordDiscard(context, input.paths, input.fromCommit);
        begun = snapshot === null ? null : { context, snapshot };
      }
      for (const pathspecs of literalPathspecBatches(toRestore)) {
        await runGitCommand(cwd, { command: 'checkout', positionals: [targetReference, '--', ...pathspecs] });
      }
      for (const pathspecs of literalPathspecBatches(toRemove)) {
        await runGitCommand(cwd, { command: 'reset', positionals: ['--', ...pathspecs] });
      }
      await confirmClaim();
      await mapBounded(toRemove, (removedPath) => rm(path.join(cwd, removedPath), { force: true }));

      const changes = await mapBounded(input.paths, async (requestedPath): Promise<GitMergeFileChange> => {
        const before = discarded.get(requestedPath) ?? null;
        const base = before === null ? {} : { base: before };
        try {
          const content = await readFile(path.join(cwd, requestedPath));
          return { type: 'modified', path: requestedPath, content, mimeType: guessMimeType(requestedPath), ...base };
        } catch {
          return { type: 'removed', path: requestedPath, ...base };
        }
      });
      return { success: true, value: changes };
    } catch {
      if (begun !== null && !(await rollBack(begun.context, begun.snapshot).then(() => true, () => false))) {
        return { success: false, error: new LandingUnfinishedError() };
      }
      return { success: false, error: new GitCommandFailedError('The changes could not be discarded.') };
    }
  }

  /** Every file path recorded in a commit's tree; none for a `HEAD` that has no commit yet. */
  private async listTreeFiles(cwd: string, fromCommit: string | undefined): Promise<ReadonlySet<string>> {
    if (fromCommit === undefined && (await readUnbornBranch(cwd)) !== null) return new Set();
    const { stdout } = await runGitCommand(cwd, {
      command: 'ls-tree',
      flags: ['-r', '-z', '--name-only', '--full-tree'],
      positionals: [fromCommit ?? 'HEAD'],
    });
    return new Set(stdout.split('\0').filter((entry) => entry.length > 0));
  }

  /**
   * Reads the exact state of the given working-tree files: the checked-out commit and a SHA-256
   * digest of each file's bytes. Read from disk rather than from git's index, whose cached stat data
   * could call a file unchanged that is not.
   *
   * @param projectId - The project whose working tree to read.
   * @param paths - The files to digest, project-relative.
   * @returns The state; a `GitCommandFailedError` when a path leaves the working tree or a file or
   *   the repository cannot be read.
   */
  async readContentState(
    projectId: ProjectId,
    paths: readonly string[],
  ): Promise<Result<GitContentState, GitCommandFailedError>> {
    const cwd = resolveWorkingTreePath(this.storageRoot, projectId);
    if (paths.some((requestedPath) => !staysInsideWorkingTree(cwd, requestedPath))) {
      return { success: false, error: new GitCommandFailedError('A path escapes the project working tree.') };
    }
    try {
      const hasCommits = (await readUnbornBranch(cwd)) === null;
      const head = hasCommits
        ? await runGitCommand(cwd, { command: 'rev-parse', flags: ['--verify', '-q', 'HEAD'] })
        : null;
      const headCommit = head === null ? null : readRevParseAnswer(head.stdout);
      const digests = await mapBounded(
        paths,
        async (requestedPath): Promise<[string, string | null]> => [requestedPath, await digestFile(path.join(cwd, requestedPath))],
      );
      return { success: true, value: { headCommit, digests: new Map(digests) } };
    } catch {
      return { success: false, error: new GitCommandFailedError('The state of the changed files could not be read.') };
    }
  }
}
