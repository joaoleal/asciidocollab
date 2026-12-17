import { cp, mkdir, mkdtemp, lstat, readFile, realpath, rm, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  AuthenticationFailedError,
  GitCommandFailedError,
  NonFastForwardError,
  RemoteAccessDeniedError,
  RemoteAlreadyInitializedError,
  RemoteRepositoryNotFoundError,
  RepositoryTooLargeError,
  RepositoryUnreachableError,
  type ClonedFileEntry,
  type ClonedRepository,
  type GitAttachError,
  type GitAttachInput,
  type GitAttachOutcome,
  type GitCloneInput,
  type GitFetchInput,
  type GitFetchResult,
  type GitPublishedFetchResult,
  type GitInitializeError,
  type GitInitializeInput,
  type GitInitializeOutcome,
  type GitPushError,
  type GitPushInput,
  type GitPushResult,
  type GitRemoteAccessCheck,
  type GitRemoteBranchListing,
  type ProjectId,
  type ProjectRepository,
  type Result,
} from '@asciidocollab/domain';
import { type HostAddressResolver } from './egress-allowlist.js';
import { RemoteEgressGuard, type AdmittedGitRemote, type RemoteCredential } from './remote-egress-guard.js';
import {
  checkOutBranch,
  escapesWorkingRoot,
  readRevParseAnswer,
  toEgressRefusal,
  toFetchFailure,
} from './git-command-helpers.js';
import { guessMimeType } from './guess-mime-type.js';
import { parseLsRemoteBranches } from './output-parsers.js';
import { BACKUP_REF_PREFIX } from './backup-references.js';
import { declaresLfsFilter } from './lfs-pointer.js';
import { writeManagedGitignore } from './managed-gitignore.js';
import { measureWorkingTreeSizeBytes, repoSizeExceedsLimit } from './repo-size.js';
import { GitProcessError, runGitCommand } from './run-git-command.js';
import { resolveWorkingTreePath } from './working-tree.js';

/**
 * The commit message recorded for {@link RealGitCommandRunner.initializeAndPublish}'s initial
 * commit — the first commit an existing, previously non-git project ever gets.
 */
const INITIAL_COMMIT_MESSAGE = 'Initial commit';

/** The branch {@link RealGitCommandRunner.initializeAndPublish} publishes under when `input.branch` is omitted. */
const DEFAULT_INITIALIZE_BRANCH = 'main';

/**
 * Maps a failure from the network-facing steps of {@link RemoteOps.clone} to this port's typed
 * clone error union, using {@link GitProcessError.networkFailureKind} when the failure was
 * classified as a reachability or credential problem, and a generic `GitCommandFailedError` for
 * everything else (a missing branch, an oversized remote once a size limit is enforced, and so on).
 *
 * @param error - The failure thrown by the underlying clone invocation.
 * @returns The typed error the port surfaces for the failure.
 */
function toCloneFailure(
  error: unknown,
): RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError {
  if (error instanceof GitProcessError) {
    if (error.networkFailureKind === 'unreachable') return new RepositoryUnreachableError();
    if (error.networkFailureKind === 'authentication-failed') return new AuthenticationFailedError();
  }
  return new GitCommandFailedError('The repository could not be cloned.');
}

/**
 * Maps a failure from an `ls-remote` probe ({@link RemoteOps.checkRemoteAccess},
 * {@link RemoteOps.listRemoteBranches}) to this port's narrower error union (no
 * `GitCommandFailedError` case exists here), using the finer refusal reading where there is one: a
 * token the host refused permission to becomes a `RemoteAccessDeniedError`, and a host reporting no
 * repository at the URL a `RemoteRepositoryNotFoundError` — each a subclass of the coarse error, so
 * callers that only know the coarse kinds are unaffected. A failure this runner cannot positively
 * classify as a rejected credential is treated as the remote being unreachable — the conservative
 * default, since an unclassified failure gives no evidence the credential was ever actually
 * evaluated.
 *
 * @param error - The failure thrown by the underlying probe.
 * @returns The typed error the port surfaces for the failure.
 */
function toRemoteAccessFailure(error: unknown): RepositoryUnreachableError | AuthenticationFailedError {
  if (error instanceof GitProcessError) {
    // The finer refusal reading wins: a 403 is also a coarse `authentication-failed`, but "the token
    // lacks access" is advice the user can act on where "the token was rejected" misleads.
    if (error.remoteRefusalKind === 'access-denied') return new RemoteAccessDeniedError();
    if (error.networkFailureKind === 'authentication-failed') return new AuthenticationFailedError();
    if (error.remoteRefusalKind === 'repository-not-found') return new RemoteRepositoryNotFoundError();
  }
  return new RepositoryUnreachableError();
}

/**
 * Maps a failure from {@link RemoteOps.push}'s `git push` invocation to this port's typed push
 * error union, using {@link GitProcessError.networkFailureKind} — a rejected non-fast-forward push
 * is distinguished from the remote being unreachable or rejecting the credential, and anything
 * unclassified falls back to a generic `GitCommandFailedError`.
 *
 * @param error - The failure thrown by the underlying push invocation.
 * @returns The typed error the port surfaces for the failure.
 */
function toPushFailure(
  error: unknown,
): NonFastForwardError | RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError {
  if (error instanceof GitProcessError) {
    if (error.networkFailureKind === 'non-fast-forward') return new NonFastForwardError();
    if (error.networkFailureKind === 'unreachable') return new RepositoryUnreachableError();
    if (error.networkFailureKind === 'authentication-failed') return new AuthenticationFailedError();
  }
  return new GitCommandFailedError('The push could not be completed.');
}

/**
 * Maps a failure from {@link RemoteOps.initializeAndPublish}'s init→remote-add→commit→push
 * sequence to this port's typed initialize error union (excluding
 * {@link RemoteAlreadyInitializedError}, which is only ever returned by the earlier, separate
 * remote-empty check) — the same reachability/credential classification {@link toCloneFailure}
 * performs, with a generic `GitCommandFailedError` fallback for a local failure (for example, the
 * initial commit itself failing) or an unclassified network failure.
 *
 * @param error - The failure thrown by the underlying sequence.
 * @returns The typed error the port surfaces for the failure.
 */
function toInitializeFailure(
  error: unknown,
): RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError {
  if (error instanceof GitProcessError) {
    if (error.networkFailureKind === 'unreachable') return new RepositoryUnreachableError();
    if (error.networkFailureKind === 'authentication-failed') return new AuthenticationFailedError();
  }
  return new GitCommandFailedError('The project could not be initialized and published.');
}

/**
 * Names the branch a fresh clone checked out, or null when it checked out nothing because the
 * remote's `HEAD` points at a branch that does not exist (an unborn `HEAD` in the clone). Only that
 * case reads as null: any other failure of the follow-up read still throws.
 */
async function readCheckedOutBranch(workingDirectory: string): Promise<string | null> {
  try {
    await runGitCommand(workingDirectory, { command: 'rev-parse', flags: ['--verify', '--quiet', 'HEAD'] });
  } catch (error) {
    // `--verify --quiet` exits 1, silently, exactly when `HEAD` resolves to no commit.
    if (error instanceof GitProcessError && error.exitCode === 1) return null;
    throw error;
  }
  const output = await runGitCommand(workingDirectory, { command: 'rev-parse', flags: ['--abbrev-ref', 'HEAD'] });
  return readRevParseAnswer(output.stdout);
}

/**
 * Reports whether a cloned working tree's `.gitattributes` (if any) declares a Large File Storage
 * filter, the signal {@link RemoteOps.clone} uses to decide whether it needs to invoke `git lfs` at
 * all — a repository that never uses LFS never requires the `git-lfs` extension to be installed.
 *
 * @param workingDirectory - The clone's working tree root.
 * @returns True when the working tree's `.gitattributes` declares an LFS filter.
 */
async function workingTreeUsesLfs(workingDirectory: string): Promise<boolean> {
  const content = await readFile(path.join(workingDirectory, '.gitattributes'), 'utf8').catch(() => '');
  return declaresLfsFilter(content);
}

/**
 * Reports whether `commit`'s own `.gitattributes` declares a Large File Storage filter — the attach
 * path's counterpart of {@link workingTreeUsesLfs}, read from the commit because an attach never
 * writes the working tree (the project's own files stay, and may have no `.gitattributes` at all).
 *
 * @param cwd - The working tree whose repository holds `commit`.
 * @param commit - The commit to read `.gitattributes` from.
 * @returns True when the commit's root `.gitattributes` declares an LFS filter; false when it has none.
 */
async function treeUsesLfs(cwd: string, commit: string): Promise<boolean> {
  const content = await runGitCommand(cwd, { command: 'cat-file', flags: ['blob', `${commit}:.gitattributes`] })
    .then((output) => output.stdout)
    .catch(() => '');
  return declaresLfsFilter(content);
}

/**
 * Makes a repository LFS-aware and fills its local LFS store with the objects `commit` references:
 * installs the filter locally (so `status` compares a project file with the tracked object through the
 * clean filter, a commit stores a pointer rather than the raw bytes, and a checkout smudges) and
 * downloads those objects, so a later checkout of `commit` — an attach's restore of a file, a pull's
 * merge, a branch switch — smudges them from the local store and never leaves pointer text in the
 * working tree. Those checkouts run without a credential and offline for LFS (see `runGitCommand`),
 * so this download is the ONLY way an object reaches the working tree.
 *
 * @param cwd - The project's working tree.
 * @param credential - The operation's credential.
 * @param admitted - The admitted remote (see {@link RemoteOps.assertRemoteAllowed}).
 * @param commit - The commit whose objects to download.
 */
async function fetchLfsObjects(
  cwd: string,
  credential: RemoteCredential,
  admitted: AdmittedGitRemote,
  commit: string,
): Promise<void> {
  await runGitCommand(cwd, { command: 'lfs', flags: ['install', '--local'] });
  await admitted.withLargeFiles(credential, (config) =>
    runGitCommand(cwd, {
      command: 'lfs',
      flags: ['fetch'],
      positionals: ['origin', commit],
      optionsTerminator: '--',
      config,
      credential: { username: credential.username, token: credential.token },
    }),
  );
}

/** The failure a pull, switch or attach reports when the objects a commit references cannot be downloaded. */
function largeFilesUnavailable(): GitCommandFailedError {
  return new GitCommandFailedError('Large file storage objects for this repository could not be retrieved.');
}

/**
 * Before an attach re-points a local branch at the remote's tip, keeps any commits only that branch
 * held reachable: when the branch exists and its tip is not already in the remote's history (work
 * committed for a previous remote and never pushed), its tip is pinned under a fresh
 * `refs/adc/undo/<uuid>` — a RECOVERY HANDLE in the backup-ref namespace's terms (a ref with no
 * snapshot, see `backup-references.ts`). Nothing elects it as an undo point; it keeps the commits out
 * of `git gc`'s reach until the next content operation's inline prune supersedes it, which is the
 * namespace's one-undo-point retention rule unchanged.
 *
 * @param cwd - The project's working tree.
 * @param branchReference - The local branch about to be re-pointed, e.g. `refs/heads/main`.
 * @param remoteHead - The commit it is about to point at.
 */
async function pinCommitsTheBranchWouldDrop(cwd: string, branchReference: string, remoteHead: string): Promise<void> {
  const previous = await runGitCommand(cwd, { command: 'rev-parse', flags: ['--verify', '-q'], positionals: [branchReference] })
    .then((output) => readRevParseAnswer(output.stdout))
    .catch(() => null);
  if (previous === null || previous === remoteHead) return;
  const contained = await runGitCommand(cwd, { command: 'merge-base', flags: ['--is-ancestor'], positionals: [previous, remoteHead] })
    .then(() => true)
    .catch(() => false);
  if (contained) return;
  await runGitCommand(cwd, { command: 'update-ref', positionals: [`${BACKUP_REF_PREFIX}${randomUUID()}`, previous] });
}

/**
 * Reads every file `git ls-files` reports as tracked in `workingDirectory` (the clone's default,
 * or requested, branch) into this port's `ClonedFileEntry` shape. `.git/` is never among them —
 * `ls-files` only ever lists tracked blobs, never the repository's own metadata directory.
 *
 * A tracked path that is a symbolic link resolving outside `workingDirectory` is skipped outright:
 * `readFile` follows symlinks, so an untrusted clone containing one pointed at an arbitrary host
 * path (`/etc/passwd`, another project's storage, ...) must never be allowed to smuggle that
 * file's bytes into the imported project under an innocuous-looking name.
 *
 * A running total of every materialized file's size is checked against `maxRepoSizeMB` on every
 * iteration — defense-in-depth against unbounded memory growth: {@link RemoteOps.clone} already
 * rejects an oversized working tree before this ever runs, but this second, cheaper-to-miss check
 * means a race, or any future caller that skips that pre-check, still cannot read an unbounded
 * number of bytes into memory before failing. The same {@link repoSizeExceedsLimit} comparison
 * enforces both checks, so there is exactly one limit.
 *
 * @param workingDirectory - The clone's working tree root.
 * @param maxRepoSizeMB - The configured maximum repository size, in megabytes.
 * @returns Every safely-readable tracked file, as a `ClonedFileEntry`.
 * @throws {RepositoryTooLargeError} If the running total of materialized bytes exceeds `maxRepoSizeMB`.
 */
async function materializeEntries(workingDirectory: string, maxRepoSizeMB: number): Promise<ClonedFileEntry[]> {
  const { stdout } = await runGitCommand(workingDirectory, { command: 'ls-files', flags: ['-z'] });
  const relativePaths = stdout.split('\0').filter((entry) => entry.length > 0);

  const entries: ClonedFileEntry[] = [];
  let totalBytes = 0;
  for (const relativePath of relativePaths) {
    const absolutePath = path.join(workingDirectory, relativePath);

    const stats = await lstat(absolutePath);
    if (stats.isSymbolicLink()) {
      const target = await realpath(absolutePath).catch(() => null);
      const relativeToRoot = target ? path.relative(workingDirectory, target) : null;
      const escapesWorkingTree = relativeToRoot === null || escapesWorkingRoot(relativeToRoot);
      if (escapesWorkingTree) continue;
    }

    // `readFile` follows a symlink, so the bytes it reads are the TARGET's, not the link's. Count the
    // followed (`stat`) size for a symlink so the running total reflects what is actually read into
    // memory; `lstat`'s own size (the link path's length) would undercount against the repo-size cap.
    let readableBytes = stats.size;
    if (stats.isSymbolicLink()) {
      const targetStats = await stat(absolutePath);
      readableBytes = targetStats.size;
    }
    totalBytes += readableBytes;
    if (repoSizeExceedsLimit(totalBytes, maxRepoSizeMB)) {
      throw new RepositoryTooLargeError();
    }

    const content = await readFile(absolutePath);
    entries.push({ path: relativePath, content, mimeType: guessMimeType(relativePath) });
  }
  return entries;
}

/**
 * Creates the project's working directory when it does not exist yet (a project nobody has added a
 * file to has none). Never touches an existing directory's content.
 *
 * @param cwd - The project's working directory.
 * @returns Whether the directory exists afterwards.
 */
async function ensureProjectDirectory(cwd: string): Promise<boolean> {
  return mkdir(cwd, { recursive: true })
    .then(() => true)
    .catch(() => false);
}

/**
 * The refspec that pushes a branch to the branch of the same name. The full names keep a branch whose
 * own name starts with `+` from being read as a forced push of another one.
 */
function branchRefspec(branch: string): string {
  return `refs/heads/${branch}:refs/heads/${branch}`;
}

/** Whether anything exists at `target` (a file, a directory, or a dangling link). */
async function pathExists(target: string): Promise<boolean> {
  try {
    await lstat(target);
    return true;
  } catch {
    return false;
  }
}

/** What one {@link listRemoteReferences} call contacts: an admitted remote and its credential. */
interface RemoteListing {
  /** The remote URL, already admitted by the egress guard. */
  readonly remoteUrl: string;
  /** The username git presents. */
  readonly username: string;
  /** The plaintext token, handed over out-of-band. */
  readonly token: string;
  /** The admission (see {@link RemoteOps.assertRemoteAllowed}). */
  readonly admitted: AdmittedGitRemote;
}

/**
 * Runs `git ls-remote` against a remote URL in an empty scratch directory. Listing a remote needs no
 * repository, so it never runs in a project's directory, whose files are written by users.
 *
 * @param remote - The admitted remote and how to authenticate to it.
 * @param flags - Static `ls-remote` flags.
 * @param patterns - The refs to list; every ref when left out.
 * @returns The command's output.
 * @throws {GitProcessError} If the remote cannot be listed.
 */
async function listRemoteReferences(
  remote: RemoteListing,
  flags: readonly string[] = [],
  patterns: readonly string[] = [],
): Promise<string> {
  const scratchDirectory = await mkdtemp(path.join(tmpdir(), 'git-worker-remote-list-'));
  try {
    const { stdout } = await runGitCommand(scratchDirectory, {
      command: 'ls-remote',
      flags,
      positionals: [remote.remoteUrl, ...patterns],
      config: remote.admitted.config,
      credential: { username: remote.username, token: remote.token },
    });
    return stdout;
  } finally {
    await rm(scratchDirectory, { recursive: true, force: true });
  }
}

/**
 * Network-facing git operations: the clone/fetch/push/initialize/access-check operations that reach
 * a remote. Every method that contacts a remote gates on {@link RemoteOps.assertRemoteAllowed}
 * first, and authenticates out-of-band via `GIT_ASKPASS` — the token never rides argv, the remote
 * URL, `.git/config`, or any log/error.
 */
export class RemoteOps {
  /**
   * @param storageRoot - Root directory for per-project storage (see {@link resolveWorkingTreePath}).
   * @param allowedHosts - The configured git network egress allowlist (`git.egress.allowedHosts`).
   *   Defaults to empty (deny-by-default) so a caller that omits it can never reach a remote.
   * @param resolveHost - Overrides the DNS resolution {@link RemoteOps.assertRemoteAllowed}
   *   validates a remote host's address against. Defaults to real DNS resolution; only ever
   *   overridden by tests, the same seam `assertRemoteHostAllowed` itself already exposes.
   * @param maxRepoSizeMB - Maximum repository size, in megabytes, {@link RemoteOps.clone} enforces
   *   against the cloned working tree (`git.maxRepoSizeMB`).
   * @param projectRepository - Reads the project row whose `gitIgnorePatterns`
   *   {@link RemoteOps.initializeAndPublish} merges into the managed `.gitignore` it writes. Optional
   *   so a test exercising unrelated behavior need not construct one; the composition root always
   *   supplies the real one. When omitted, the patterns are UNKNOWN rather than empty — the write
   *   then preserves whatever user block the working tree's `.gitignore` already holds (see
   *   {@link RemoteOps.readProjectIgnorePatterns}).
   * @param loopbackExemptHosts - Allowlisted hosts permitted to resolve to loopback — a local
   *   development git server only (see `assertRemoteHostAllowed`). Empty by default.
   * @param egressGuard - The egress decision shared with the other network-facing ops; built from
   *   the three egress parameters above (user-named Data Center servers off) when omitted.
   */
  constructor(
    private readonly storageRoot: string,
    allowedHosts: readonly string[],
    resolveHost: HostAddressResolver | undefined,
    private readonly maxRepoSizeMB: number,
    private readonly projectRepository?: ProjectRepository,
    loopbackExemptHosts: readonly string[] = [],
    egressGuard?: RemoteEgressGuard,
  ) {
    this.egressGuard = egressGuard ?? new RemoteEgressGuard({ allowedHosts, resolveHost, loopbackExemptHosts });
  }

  private readonly egressGuard: RemoteEgressGuard;

  /**
   * Reads the project's persisted maintainer-editable ignore patterns — the ones the owner-gated
   * `PUT /api/projects/:id/git-ignore-patterns` route stores on the project and that the managed
   * `.gitignore`'s user section is built from. Returns the three-state value
   * {@link writeManagedGitignore} takes: the patterns, `null` when the project genuinely has none
   * recorded, or `undefined` when they are UNKNOWN here — no repository was injected, or the project
   * row is gone — so the write preserves any user block already in the file rather than emptying it.
   *
   * A repository read that THROWS is deliberately not caught: publishing a working tree whose
   * `.gitignore` is missing patterns the owner asked for would commit and push content they excluded,
   * so a failed read fails the initialize (its caller's `.git` teardown leaves the project cleanly
   * retryable) rather than publishing the wrong thing.
   *
   * @param projectId - The project whose patterns to read.
   * @returns The patterns, null when none are recorded, or undefined when they cannot be known.
   */
  private async readProjectIgnorePatterns(projectId: ProjectId): Promise<string | null | undefined> {
    if (!this.projectRepository) return undefined;
    const project = await this.projectRepository.findById(projectId);
    if (project === null) return undefined;
    return project.gitIgnorePatterns;
  }

  /**
   * Gates a git network operation on the egress policy before any `git` process is spawned (see
   * {@link RemoteEgressGuard}): the administrator allowlist with its private-address refusal, or —
   * for a connection that named its Bitbucket Data Center server — that server's narrow exemption,
   * which also proves the server is Bitbucket.
   *
   * On the allowlist path the resolved address is checked, not pinned (the residual DNS-rebinding
   * window `assertRemoteHostAllowed` documents). On the user-server path every connection of git and
   * git-lfs is pinned to the vetted addresses, closing that window.
   *
   * @param remoteUrl - The remote URL the caller is about to contact.
   * @param serverUrl - The Data Center server the connection named, or null/undefined for none.
   * @returns The admitted remote, holding the git config every network `git` call of this operation
   *   carries and the way to run a call that moves large files.
   * @throws {RemoteHostNotAllowedError} If the remote is refused.
   */
  async assertRemoteAllowed(remoteUrl: string, serverUrl?: string | null): Promise<AdmittedGitRemote> {
    return this.egressGuard.admitGitRemote(remoteUrl, serverUrl);
  }

  /**
   * Verifies a remote can be reached and that `check.token` authenticates against it, without
   * cloning or otherwise materializing any working tree — a cheap `git ls-remote` probe run in a
   * throwaway scratch directory, gated on {@link RemoteOps.assertRemoteAllowed} exactly as
   * {@link RemoteOps.clone} is.
   *
   * @param check - The remote URL and the plaintext token to check it with.
   * @returns Success once the remote is reachable and the token was accepted; a
   *   `RepositoryUnreachableError`/`AuthenticationFailedError` otherwise.
   */
  async checkRemoteAccess(
    check: GitRemoteAccessCheck,
  ): Promise<Result<void, RepositoryUnreachableError | AuthenticationFailedError>> {
    let admitted: AdmittedGitRemote;
    try {
      admitted = await this.assertRemoteAllowed(check.remoteUrl, check.serverUrl);
    } catch (error) {
      return { success: false, error: toEgressRefusal(error) };
    }

    try {
      await listRemoteReferences({ ...check, admitted });
      return { success: true, value: undefined };
    } catch (error) {
      return { success: false, error: toRemoteAccessFailure(error) };
    }
  }

  /**
   * Lists a remote's branches and default branch with `git ls-remote --symref <url> HEAD
   * refs/heads/*`, authenticated out-of-band exactly like {@link RemoteOps.checkRemoteAccess} and
   * gated on the same {@link RemoteOps.assertRemoteAllowed} egress/SSRF check before any process is
   * spawned. Runs in a throwaway scratch directory and materializes nothing.
   *
   * @param check - The remote URL and the plaintext token to list it with.
   * @returns The remote's branches and default branch (an empty remote has no branches); or the same
   *   refusals {@link RemoteOps.checkRemoteAccess} returns.
   */
  async listRemoteBranches(
    check: GitRemoteAccessCheck,
  ): Promise<Result<GitRemoteBranchListing, RepositoryUnreachableError | AuthenticationFailedError>> {
    let admitted: AdmittedGitRemote;
    try {
      admitted = await this.assertRemoteAllowed(check.remoteUrl, check.serverUrl);
    } catch (error) {
      return { success: false, error: toEgressRefusal(error) };
    }

    try {
      const listed = await listRemoteReferences({ ...check, admitted }, ['--symref'], ['HEAD', 'refs/heads/*']);
      return { success: true, value: parseLsRemoteBranches(listed) };
    } catch (error) {
      return { success: false, error: toRemoteAccessFailure(error) };
    }
  }

  /**
   * Clones a remote's branch (its default when `input.branch` is omitted) into a temporary
   * scratch working tree — never a project's own storage, which does not exist yet at import
   * time — and returns every tracked file it contains, then removes the scratch tree regardless
   * of outcome.
   *
   * Order of operations: {@link RemoteOps.assertRemoteAllowed} gates the whole call before any
   * network attempt; a plain `clone` fetches every branch and checks out the remote's default; the
   * default branch's name is read off that checkout before anything might switch away from it (so
   * the returned `defaultBranch` always names the remote's actual default, never whatever branch
   * ends up checked out); a requested non-default branch is then checked out over it; an LFS pull
   * runs only if the working tree's `.gitattributes` actually declares one (see
   * {@link workingTreeUsesLfs}), so a repository that never uses LFS never requires the `git-lfs`
   * extension — and that LFS transfer's endpoint is pinned by the admission (see
   * {@link AdmittedGitRemote.withLargeFiles}) so a repo-supplied `.lfsconfig` cannot redirect it off-host; and
   * finally `headCommit` and the tracked file set are read off whatever ended up checked out.
   *
   * @param input - The remote URL, the plaintext token to authenticate with, and the branch to
   *   clone (defaults to the remote's default branch).
   * @returns The cloned repository's files and the branch/commit they were cloned at; a
   *   `RepositoryUnreachableError`/`AuthenticationFailedError` on the same terms as
   *   {@link RemoteOps.checkRemoteAccess}, a `RepositoryTooLargeError` when the cloned working tree
   *   exceeds `maxRepoSizeMB`, or a `GitCommandFailedError` for any other failure.
   */
  async clone(
    input: GitCloneInput,
  ): Promise<
    Result<
      ClonedRepository,
      RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError | RepositoryTooLargeError
    >
  > {
    let admitted: AdmittedGitRemote;
    try {
      admitted = await this.assertRemoteAllowed(input.remoteUrl, input.serverUrl);
    } catch (error) {
      return { success: false, error: toEgressRefusal(error) };
    }

    // Clone into an isolated scratch directory first: every size/LFS/symlink check runs against it
    // BEFORE it is ever adopted as the project's working tree (below), so an oversized, unreachable,
    // or otherwise rejected clone leaves no working tree behind — and the scratch tree is always
    // removed in the `finally`, whether or not it was adopted.
    const scratchParent = await mkdtemp(path.join(tmpdir(), 'git-worker-clone-'));
    const workingDirectory = path.join(scratchParent, 'clone');

    try {
      try {
        await runGitCommand(scratchParent, {
          command: 'clone',
          flags: ['--quiet'],
          positionals: [input.remoteUrl, workingDirectory],
          config: admitted.config,
          credential: { username: input.username, token: input.token },
        });
      } catch (error) {
        return { success: false, error: toCloneFailure(error) };
      }

      // Null when the remote's `HEAD` names a branch that does not exist (a bare repository created
      // with `--initial-branch=main` that only ever received another branch): the clone then checks
      // nothing out. A requested branch can still be imported — it is the only branch there is to
      // record as the default — but with none requested there is nothing to fall back on.
      const remoteDefaultBranch = await readCheckedOutBranch(workingDirectory);
      const defaultBranch = remoteDefaultBranch ?? input.branch;
      if (defaultBranch === undefined) {
        // An empty repository has nothing to import at all; only a remote that HAS branches can be
        // helped by naming one.
        const branches = await runGitCommand(workingDirectory, {
          command: 'for-each-ref',
          flags: ['--count=1', '--format=%(refname)', 'refs/remotes/origin/'],
        });
        return {
          success: false,
          error: new GitCommandFailedError(
            branches.stdout.trim().length === 0
              ? 'The repository could not be cloned.'
              : "The remote's default branch does not exist. Choose one of its branches to import.",
          ),
        };
      }

      if (input.branch && input.branch !== remoteDefaultBranch) {
        try {
          await checkOutBranch(workingDirectory, input.branch);
        } catch {
          return {
            success: false,
            error: new GitCommandFailedError('The requested branch could not be checked out.'),
          };
        }
      }

      if (await workingTreeUsesLfs(workingDirectory)) {
        try {
          await runGitCommand(workingDirectory, { command: 'lfs', flags: ['install', '--local'] });
          // The admission pins the transfer endpoint at git's highest-precedence command-line config
          // level, so a cloned repo's attacker-controlled `.lfsconfig` (or an `lfs.url` in
          // `.git/config`) can never redirect this transfer, and the credential, to another host.
          await admitted.withLargeFiles(input, (config) =>
            runGitCommand(workingDirectory, {
              command: 'lfs',
              flags: ['pull'],
              config,
              credential: { username: input.username, token: input.token },
            }),
          );
        } catch {
          return {
            success: false,
            error: new GitCommandFailedError('Large file storage objects for this repository could not be retrieved.'),
          };
        }
      }

      const headCommitOutput = await runGitCommand(workingDirectory, { command: 'rev-parse', flags: ['HEAD'] });
      const headCommit = readRevParseAnswer(headCommitOutput.stdout);

      // Measured BEFORE materializeEntries reads a single byte of tracked-file content into
      // memory — a clone that already exceeds the ceiling fails here, rather than after paying the
      // cost (and OOM risk) of reading every file first. Measures the checked-out working tree
      // (post `git lfs pull`), so a smudged LFS object's real size is counted, not just what git's
      // own object store holds.
      const totalSizeBytes = await measureWorkingTreeSizeBytes(workingDirectory);
      if (repoSizeExceedsLimit(totalSizeBytes, this.maxRepoSizeMB)) {
        return { success: false, error: new RepositoryTooLargeError() };
      }

      const entries = await materializeEntries(workingDirectory, this.maxRepoSizeMB);

      // Every check has passed: adopt the clone — `.git`, origin remote, remote-tracking refs, and
      // the checked-out HEAD — as the project's own working tree, so every later git operation
      // (status, commit, push, pull, branch) runs against a real repository at the cloned HEAD.
      // INITIALIZE builds its tree in place; an import must clone first, so it copies the validated
      // tree into place here. A plain `git clone` already created `refs/remotes/origin/<branch>`,
      // so the behind-ahead read is correct immediately, with none of the manual `update-ref`
      // INITIALIZE needs after its push. A recursive copy (not a rename) so the scratch and the
      // project working tree need not share a filesystem; a stale tree from an abandoned prior
      // import is cleared first so the copy always lands on empty ground.
      const workingTreePath = resolveWorkingTreePath(this.storageRoot, input.projectId);
      await rm(workingTreePath, { recursive: true, force: true });
      await mkdir(path.dirname(workingTreePath), { recursive: true });
      await cp(workingDirectory, workingTreePath, { recursive: true });

      return { success: true, value: { defaultBranch, headCommit, entries } };
    } catch (error) {
      if (error instanceof RepositoryTooLargeError) return { success: false, error };
      return { success: false, error: new GitCommandFailedError('The repository could not be cloned.') };
    } finally {
      await rm(scratchParent, { recursive: true, force: true });
    }
  }

  /**
   * Pushes the project's current branch to its remote, authenticating out-of-band with
   * `input.token` exactly as {@link RemoteOps.clone} does — the token rides `GIT_ASKPASS`, never
   * argv.
   *
   * @param projectId - The project whose working tree to push from.
   * @param input - The remote URL, the plaintext token to authenticate with, and the branch to push.
   * @returns The remote branch's new tip commit on success; a {@link NonFastForwardError} when the
   *   remote has commits this branch does not, a {@link RepositoryUnreachableError}/
   *   {@link AuthenticationFailedError} on the same terms as {@link RemoteOps.checkRemoteAccess}, or
   *   a {@link GitCommandFailedError} for any other failure.
   */
  async push(projectId: ProjectId, input: GitPushInput): Promise<Result<GitPushResult, GitPushError>> {
    const cwd = resolveWorkingTreePath(this.storageRoot, projectId);

    let admitted: AdmittedGitRemote;
    try {
      admitted = await this.assertRemoteAllowed(input.remoteUrl, input.serverUrl);
    } catch (error) {
      return { success: false, error: toEgressRefusal(error) };
    }

    try {
      // The `pre-push` hook git-lfs installs uploads the large files the pushed commits reference.
      await admitted.withLargeFiles(input, (config) =>
        runGitCommand(cwd, {
          command: 'push',
          positionals: [input.remoteUrl, branchRefspec(input.branch)],
          config,
          credential: { username: input.username, token: input.token },
        }),
      );
    } catch (error) {
      return { success: false, error: toPushFailure(error) };
    }

    // A successful push uploads the commit but does not advance any local remote-tracking ref, so
    // the behind-ahead read (which compares against refs/remotes/origin/<branch>) would keep
    // reporting the branch as ahead until the periodic background fetch runs. Advance it now — after
    // a successful push, origin/<branch> is exactly HEAD — so the ahead/behind count (and the "up to
    // date" state) is correct immediately, with no extra network round-trip. This is kept OUTSIDE
    // the network-push try, and its own failure is deliberately swallowed: the push itself already
    // succeeded, so a failure to advance a purely local convenience ref must never be surfaced as a
    // push failure — the next background fetch will reconcile the ref regardless.
    try {
      await runGitCommand(cwd, {
        command: 'update-ref',
        positionals: [`refs/remotes/origin/${input.branch}`, 'HEAD'],
      });
    } catch {
      // Intentionally ignored — see the note above; the push is already durably successful.
    }

    const headCommitOutput = await runGitCommand(cwd, { command: 'rev-parse', flags: ['HEAD'] });
    return { success: true, value: { headCommit: readRevParseAnswer(headCommitOutput.stdout) } };
  }

  /**
   * Initializes git on an existing, previously non-git project's real working tree and publishes
   * it to a fresh, empty remote. This is the atomic init → remote-add → initial-commit → push
   * sequence this port's JSDoc documents.
   *
   * Ordering (all against `resolveWorkingTreePath(this.storageRoot, projectId)` — the project's
   * OWN working tree, never a scratch directory: its files already exist, having never been
   * git-managed before this call):
   * 1. {@link RemoteOps.assertRemoteAllowed} Gates the whole call before any network attempt.
   * 2. `git ls-remote <input.remoteUrl>`, authenticated out-of-band exactly like
   *    {@link RemoteOps.clone}, checks whether the remote already has any ref/commit. Any output at
   *    all means the remote is non-empty: this returns {@link RemoteAlreadyInitializedError}
   *    immediately, WITHOUT running `git init` or touching the working tree in any way — a non-empty
   *    remote is never overwritten.
   * 3. `git init -b <branch>` (`input.branch`, defaulting to `'main'`) creates the local repository
   *    with the published branch already checked out, so the branch this call returns as
   *    `defaultBranch` is exactly the one `git init` created — no separate rename/symbolic-ref step
   *    is needed.
   * 4. `git remote add origin <input.remoteUrl>` wires the remote — the URL as a positional after
   *    `--end-of-options`, with NO credential in this step (mirrors the port's documented contract).
   * 5. {@link writeManagedGitignore} Writes the working tree's managed `.gitignore` — the internal
   *    platform entries (`.collab/`, `*.tmp`) PLUS the project's own persisted `gitIgnorePatterns`,
   *    read through {@link RemoteOps.readProjectIgnorePatterns} — so everything that must not be
   *    tracked is excluded BEFORE anything is staged: this call is the only thing that provisions
   *    that file, since nothing else runs before it on a previously non-git project.
   * 6. `git add -A` stages every file currently in the working tree. `git add -A` never stages an
   *    ignored path, so the `.gitignore` just written is what keeps `.collab/` and `*.tmp` out of
   *    the initial commit, with no additional pathspec exclusion needed here.
   * 7. `git commit` records the initial commit under `input.author`: the user who published
   *    the project.
   * 8. `git push` publishes that commit to `origin`/`input.branch`, authenticated out-of-band
   *    exactly like {@link RemoteOps.push}.
   *
   * All-or-nothing: any failure from step 3 onward removes the working tree's `.git` directory
   * (never its actual files) before returning, so a failed publish leaves the project exactly as
   * non-git as it was before this call, ready for a clean retry. A failure in step 2 needs no such
   * cleanup — nothing was created yet.
   *
   * @param projectId - The project whose working tree to initialize and publish.
   * @param input - The remote URL, the plaintext token to authenticate with, the branch to publish
   *   under (defaults to `'main'`), and the initial commit's author.
   * @returns The initial commit's hash and the branch it was published under; a
   *   {@link RemoteAlreadyInitializedError} when the remote already has commits, a
   *   {@link RepositoryUnreachableError}/{@link AuthenticationFailedError} on the same terms as
   *   {@link RemoteOps.checkRemoteAccess}, or a {@link GitCommandFailedError} for any other failure.
   */
  async initializeAndPublish(
    projectId: ProjectId,
    input: GitInitializeInput,
  ): Promise<Result<GitInitializeOutcome, GitInitializeError>> {
    const cwd = resolveWorkingTreePath(this.storageRoot, projectId);

    let admitted: AdmittedGitRemote;
    try {
      admitted = await this.assertRemoteAllowed(input.remoteUrl, input.serverUrl);
    } catch (error) {
      return { success: false, error: toEgressRefusal(error) };
    }

    // A project nobody has added a file to has no directory yet; git cannot run in one that is missing.
    if (!(await ensureProjectDirectory(cwd))) {
      return { success: false, error: new GitCommandFailedError('The project could not be initialized and published.') };
    }

    try {
      const listed = await listRemoteReferences({ ...input, admitted });
      if (listed.trim().length > 0) {
        return { success: false, error: new RemoteAlreadyInitializedError() };
      }
    } catch (error) {
      return { success: false, error: toRemoteAccessFailure(error) };
    }

    const branch = input.branch ?? DEFAULT_INITIALIZE_BRANCH;

    try {
      await runGitCommand(cwd, { command: 'init', flags: ['-b', branch] });
      await runGitCommand(cwd, {
        command: 'remote',
        flags: ['add', 'origin'],
        positionals: [input.remoteUrl],
      });
      // The security-critical job here is excluding the internal `.collab/`/`*.tmp` entries before
      // the very first `git add -A` ever runs on this tree — but the owner's OWN patterns matter just
      // as much: `PUT /api/projects/:id/git-ignore-patterns` persists them precisely so the worker
      // merges them into this file, and publishing without them would commit and push the very paths
      // the owner excluded. This port's `input` carries none (it is domain-owned and describes the
      // remote), so they are read from the project row itself — the same route every other project
      // field reaches the worker by. An UNKNOWN read (no repository injected) yields `undefined`,
      // which preserves any user block already in the file rather than rewriting it empty.
      await writeManagedGitignore(cwd, await this.readProjectIgnorePatterns(projectId));
      await runGitCommand(cwd, { command: 'add', flags: ['-A'] });
      await runGitCommand(cwd, {
        command: 'commit',
        flags: ['-m', INITIAL_COMMIT_MESSAGE],
        identity: input.author,
      });
      // The `pre-push` hook git-lfs installs uploads the large files the pushed commits reference.
      await admitted.withLargeFiles(input, (config) =>
        runGitCommand(cwd, {
          command: 'push',
          positionals: [input.remoteUrl, branchRefspec(branch)],
          config,
          credential: { username: input.username, token: input.token },
        }),
      );

      // A successful `git push <url> <branch>` uploads the commit but does not create a
      // remote-tracking ref, so the behind-ahead read (which compares against
      // refs/remotes/origin/<branch>) has nothing to resolve until the periodic background
      // fetch first runs. Create it now — right after publish, origin/<branch> is exactly
      // HEAD — so the ahead/behind count (and the Push affordance keyed on it) is correct
      // from the moment the repository is connected, with no extra network round-trip. This
      // is kept OUTSIDE the try block that maps a failure to a `.git` teardown below, and its
      // own failure is deliberately swallowed: the push itself already succeeded, so a
      // failure to create a purely local convenience ref must never brick an already-published
      // repository — the next background fetch will reconcile the ref regardless.
      try {
        await runGitCommand(cwd, {
          command: 'update-ref',
          positionals: [`refs/remotes/origin/${branch}`, 'HEAD'],
        });
      } catch {
        // Intentionally ignored — see the note above; the push is already durably successful.
      }

      const headCommitOutput = await runGitCommand(cwd, { command: 'rev-parse', flags: ['HEAD'] });
      return {
        success: true,
        value: { headCommit: readRevParseAnswer(headCommitOutput.stdout), defaultBranch: branch },
      };
    } catch (error) {
      await rm(path.join(cwd, '.git'), { recursive: true, force: true });
      return { success: false, error: toInitializeFailure(error) };
    }
  }

  /**
   * Gives an existing project a working tree attached to a branch of an existing remote, leaving
   * every project file as it is (see `GitRemotePort.attachToRemote`):
   *
   *  1. The egress gate, then an authenticated `ls-remote` of the remote's branches and default
   *     branch (tracked when no branch was chosen). A refused token or an unreachable remote fails
   *     here, before anything on disk is touched.
   *  2. A `git init` (or, for a project that was connected before, `origin` re-pointed) and HEAD set
   *     to the branch with `symbolic-ref`, which also rejects an invalid branch name.
   *  3. When the remote has the branch, it is fetched into `origin/<branch>`, the local branch points
   *     at it and a mixed `git reset` gives the index the remote's tree without writing the working
   *     tree, so the project reads as changes against the branch. Otherwise the branch stays unborn
   *     with an empty index, every file untracked.
   *  4. The managed `.gitignore`, last, so platform-internal files never read as changes.
   *
   * On a failure after step 1, a repository and a `.gitignore` this call created are removed again.
   *
   * @param projectId - The project whose files the working tree is created around.
   * @param input - The remote URL, the credential, and the branch to track.
   * @returns The tracked branch and the remote tip it was attached at (null for an unborn branch);
   *   the egress refusals, `RepositoryUnreachableError`/`AuthenticationFailedError` on the same terms
   *   as {@link RemoteOps.checkRemoteAccess}, or a `GitCommandFailedError` for any other failure.
   */
  async attachToRemote(projectId: ProjectId, input: GitAttachInput): Promise<Result<GitAttachOutcome, GitAttachError>> {
    const cwd = resolveWorkingTreePath(this.storageRoot, projectId);

    let admitted: AdmittedGitRemote;
    try {
      admitted = await this.assertRemoteAllowed(input.remoteUrl, input.serverUrl);
    } catch (error) {
      return { success: false, error: toEgressRefusal(error) };
    }

    // A project nobody has added a file to has no directory yet; git cannot run in one that is missing.
    if (!(await ensureProjectDirectory(cwd))) {
      return { success: false, error: new GitCommandFailedError('The project could not be connected.') };
    }

    let branch: string;
    let remoteHasBranch: boolean;
    try {
      const listing = parseLsRemoteBranches(
        await listRemoteReferences({ ...input, admitted }, ['--symref'], ['HEAD', 'refs/heads/*']),
      );
      branch = input.branch ?? listing.defaultBranch ?? 'main';
      remoteHasBranch = listing.branches.includes(branch);
    } catch (error) {
      return { success: false, error: toRemoteAccessFailure(error) };
    }
    const remoteReference = `refs/heads/${branch}`;

    const hadRepository = await pathExists(path.join(cwd, '.git'));
    const hadGitignore = await pathExists(path.join(cwd, '.gitignore'));
    const trackingReference = `refs/remotes/origin/${branch}`;
    let lfsObjectsMissing = false;
    try {
      await (hadRepository
        ? runGitCommand(cwd, { command: 'remote', flags: ['remove', 'origin'] }).catch(() => undefined)
        : runGitCommand(cwd, { command: 'init', flags: ['-q'] }));
      await runGitCommand(cwd, { command: 'remote', flags: ['add', 'origin'], positionals: [input.remoteUrl] });
      await runGitCommand(cwd, { command: 'symbolic-ref', positionals: ['HEAD', remoteReference] });

      let remoteHead: string | null = null;
      if (remoteHasBranch) {
        await runGitCommand(cwd, {
          command: 'fetch',
          positionals: [input.remoteUrl, `+${remoteReference}:${trackingReference}`],
          config: admitted.config,
          credential: { username: input.username, token: input.token },
        });
        const tip = await runGitCommand(cwd, { command: 'rev-parse', positionals: [trackingReference] });
        remoteHead = readRevParseAnswer(tip.stdout);
        if (hadRepository) await pinCommitsTheBranchWouldDrop(cwd, remoteReference, remoteHead);
        await runGitCommand(cwd, { command: 'update-ref', positionals: [remoteReference, remoteHead] });
        if (await treeUsesLfs(cwd, remoteHead)) {
          lfsObjectsMissing = true;
          await fetchLfsObjects(cwd, input, admitted, remoteHead);
          lfsObjectsMissing = false;
        }
        // Mixed reset to HEAD: the index takes the branch's tree; the working tree is not written.
        await runGitCommand(cwd, { command: 'reset', flags: ['-q'] });
      } else {
        await runGitCommand(cwd, { command: 'read-tree', flags: ['--empty'] });
      }

      await writeManagedGitignore(cwd, await this.readProjectIgnorePatterns(projectId));
      return { success: true, value: { branch, remoteHead } };
    } catch (error) {
      if (!hadRepository) await rm(path.join(cwd, '.git'), { recursive: true, force: true });
      if (!hadGitignore) await rm(path.join(cwd, '.gitignore'), { force: true });
      if (lfsObjectsMissing) {
        return { success: false, error: largeFilesUnavailable() };
      }
      return { success: false, error: toFetchFailure(error) };
    }
  }

  /**
   * Fetches `input.branch` from the remote into the project's remote-tracking ref, authenticating
   * out-of-band with `input.token` exactly as {@link RemoteOps.clone}/{@link RemoteOps.push} do —
   * the token rides `GIT_ASKPASS`, never argv. Gated on {@link RemoteOps.assertRemoteAllowed}
   * before any network spawn.
   *
   * An explicit refspec (`+refs/heads/<branch>:refs/remotes/origin/<branch>`) is used rather than a
   * bare `git fetch <url> <branch>`, so `refs/remotes/origin/<branch>` is always created/advanced —
   * the tracking ref that the behind-ahead and merge reads then read locally. The leading `+`
   * allows a non-fast-forward remote history to still update the tracking ref.
   *
   * This is the fetch of a pull, so when the fetched tip tracks files with Large File Storage it
   * also downloads their objects into the local store with the same credential and admission: the merge
   * that follows runs offline for LFS (see `runGitCommand`) and smudges from that store.
   *
   * @param projectId - The project whose working tree's remote-tracking ref to update.
   * @param input - The remote URL, the plaintext token to authenticate with, and the branch to fetch.
   * @returns The remote-tracking ref's new tip on success; a `RepositoryUnreachableError`/
   *   `AuthenticationFailedError` on the same terms as {@link RemoteOps.clone}, or a
   *   `GitCommandFailedError` for any other failure (the LFS objects not downloading included).
   */
  async fetch(
    projectId: ProjectId,
    input: GitFetchInput,
  ): Promise<Result<GitFetchResult, RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError>> {
    return this.fetchTrackingReference(projectId, input, true);
  }

  /**
   * Downloads the Large File Storage objects `input.branch` references into the project's local LFS
   * store, so the checkout of a branch switch (which runs offline for LFS, see `runGitCommand`)
   * smudges real content. The branch is the local one, or else its remote-tracking ref; a branch the
   * project has neither of, or whose tree declares no LFS filter, needs nothing and contacts nothing.
   * Gated and authenticated exactly as {@link RemoteOps.fetch}.
   *
   * @param projectId - The project whose local LFS store to fill.
   * @param input - The remote URL, the credential, and the branch about to be checked out.
   * @returns Success once every object is local; the egress refusals,
   *   `RepositoryUnreachableError`/`AuthenticationFailedError`, or a `GitCommandFailedError` when the
   *   objects could not be downloaded.
   */
  async fetchLargeFilesForBranch(
    projectId: ProjectId,
    input: GitFetchInput,
  ): Promise<Result<void, RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError>> {
    const cwd = resolveWorkingTreePath(this.storageRoot, projectId);
    const commit = await this.resolveFirstCommit(cwd, [`refs/heads/${input.branch}`, `refs/remotes/origin/${input.branch}`]);
    if (commit === null || !(await treeUsesLfs(cwd, commit))) return { success: true, value: undefined };

    let admitted: AdmittedGitRemote;
    try {
      admitted = await this.assertRemoteAllowed(input.remoteUrl, input.serverUrl);
    } catch (error) {
      return { success: false, error: toEgressRefusal(error) };
    }
    try {
      await fetchLfsObjects(cwd, input, admitted, commit);
    } catch (error) {
      const failure = toFetchFailure(error);
      return { success: false, error: failure instanceof GitCommandFailedError ? largeFilesUnavailable() : failure };
    }
    return { success: true, value: undefined };
  }

  /** The commit the first of `references` that exists names, or null when none does. */
  private async resolveFirstCommit(cwd: string, references: readonly string[]): Promise<string | null> {
    for (const reference of references) {
      const commit = await runGitCommand(cwd, {
        command: 'rev-parse',
        flags: ['--verify', '-q'],
        positionals: [`${reference}^{commit}`],
      })
        .then((output) => readRevParseAnswer(output.stdout))
        .catch(() => null);
      if (commit !== null && commit.length > 0) return commit;
    }
    return null;
  }

  /**
   * The fetch behind {@link RemoteOps.fetch} and {@link RemoteOps.fetchIfPublished}. With
   * `withLargeFiles` (a pull, whose merge follows) it also downloads the LFS objects the fetched tip
   * references, with the same credential and admission, before returning — the merge runs offline for
   * LFS. A background refresh leaves them for the pull that may never come.
   */
  private async fetchTrackingReference(
    projectId: ProjectId,
    input: GitFetchInput,
    withLargeFiles: boolean,
  ): Promise<Result<GitFetchResult, RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError>> {
    const cwd = resolveWorkingTreePath(this.storageRoot, projectId);

    let admitted: AdmittedGitRemote;
    try {
      admitted = await this.assertRemoteAllowed(input.remoteUrl, input.serverUrl);
    } catch (error) {
      return { success: false, error: toEgressRefusal(error) };
    }

    try {
      await runGitCommand(cwd, {
        command: 'fetch',
        positionals: [input.remoteUrl, `+refs/heads/${input.branch}:refs/remotes/origin/${input.branch}`],
        config: admitted.config,
        credential: { username: input.username, token: input.token },
      });
    } catch (error) {
      return { success: false, error: toFetchFailure(error) };
    }

    const remoteHeadOutput = await runGitCommand(cwd, {
      command: 'rev-parse',
      positionals: [`refs/remotes/origin/${input.branch}`],
    });
    const remoteHead = readRevParseAnswer(remoteHeadOutput.stdout);

    if (withLargeFiles && (await treeUsesLfs(cwd, remoteHead))) {
      try {
        await fetchLfsObjects(cwd, input, admitted, remoteHead);
      } catch (error) {
        const failure = toFetchFailure(error);
        return { success: false, error: failure instanceof GitCommandFailedError ? largeFilesUnavailable() : failure };
      }
    }
    return { success: true, value: { remoteHead } };
  }

  /**
   * {@link RemoteOps.fetch} for a background status refresh, tolerating a branch the remote does not
   * have — a branch created locally and never pushed, or one deleted on the remote since.
   *
   * Runs the ordinary {@link RemoteOps.fetch} first, so the common (published) case costs exactly
   * one network round trip. Only when that fails with a NON-network `GitCommandFailedError` — the
   * shape git's `fatal: couldn't find remote ref refs/heads/<branch>` takes — does it confirm the
   * cause with an authenticated `git ls-remote <url> refs/heads/<branch>`, matched exactly against
   * the listed ref names, rather than reading git's English stderr. A confirmed-absent branch then
   * succeeds with a null `remoteHead`, after deleting any stale `refs/remotes/origin/<branch>` left
   * by an earlier publication so the behind/ahead read reports it as unpublished instead of comparing
   * against a commit the remote no longer has. A reachability or credential failure, an unconfirmed
   * cause, or a failed probe all return the original fetch failure unchanged.
   *
   * @param projectId - The project whose working tree's remote-tracking ref to update.
   * @param input - The remote URL, the plaintext token to authenticate with, and the branch to fetch.
   * @returns The remote-tracking ref's new tip, or null when the remote has no such branch; the
   *   same typed failures as {@link RemoteOps.fetch} otherwise.
   */
  async fetchIfPublished(
    projectId: ProjectId,
    input: GitFetchInput,
  ): Promise<
    Result<GitPublishedFetchResult, RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError>
  > {
    const fetched = await this.fetchTrackingReference(projectId, input, false);
    if (fetched.success || !(fetched.error instanceof GitCommandFailedError)) return fetched;

    const cwd = resolveWorkingTreePath(this.storageRoot, projectId);
    const remoteReference = `refs/heads/${input.branch}`;
    try {
      const admitted = await this.assertRemoteAllowed(input.remoteUrl, input.serverUrl);
      const listed = await listRemoteReferences({ ...input, admitted }, [], [remoteReference]);
      // `ls-remote` patterns match by trailing path components, so decide on an exact name match.
      const remoteHasBranch = listed
        .split('\n')
        .some((line) => line.slice(line.indexOf('\t') + 1) === remoteReference);
      if (remoteHasBranch) return fetched;

      await runGitCommand(cwd, {
        command: 'update-ref',
        flags: ['-d'],
        positionals: [`refs/remotes/origin/${input.branch}`],
      });
    } catch {
      return fetched;
    }
    return { success: true, value: { remoteHead: null } };
  }
}
