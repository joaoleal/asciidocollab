import path from 'node:path';
import {
  isProjectContentPath,
  AuthenticationFailedError,
  GitCommandFailedError,
  NotBitbucketDataCenterServerError,
  RemoteAccessDeniedError,
  RemoteAddressNotPermittedError,
  RemoteHostNotAllowedError,
  RemoteHostPrivateAddressError,
  RemoteRequiresHttpsError,
  RemoteUrlHasCredentialsError,
  RepositoryHasReservedNamesError,
  RepositoryUnreachableError,
  UserDataCenterServersDisabledError,
  hasReservedMetadataSegment,
} from '@asciidocollab/domain';
import { RemoteHostNotAllowedError as EgressRefusal, isEgressPolicyRefusal } from './egress-allowlist.js';
import { GitProcessError, runGitCommand } from './run-git-command.js';

/**
 * The fixed, non-personal identity of the runner's internal bookkeeping commits: the uncommitted
 * work it shelves under a private backup ref around a pull or branch switch. Those never reach a
 * branch. Every commit a member can see in the history — a commit, the initial publish, a merge —
 * carries that member's identity instead.
 */
export const SERVICE_COMMIT_IDENTITY = { name: 'AsciiDoc Collab', email: 'noreply@asciidocollab.invalid' } as const;

/**
 * Maps a rejection from the egress allowlist check to the typed refusal a network operation
 * returns: the domain's `RemoteHostNotAllowedError` when the server's egress POLICY refused the
 * host (not allowlisted, or resolving to a private address), so the caller can say an administrator
 * must allow it; a plain `RepositoryUnreachableError` when the host merely could not be resolved.
 * A user-named Bitbucket Data Center server has three narrower refusals of its own: an address
 * that exemption never reaches, the administrator having turned the exemption off, and a server
 * that did not identify itself as Bitbucket. An allowlisted host that resolves to a private network
 * is told apart too, since it needs the administrator's internal listing rather than the allowlist. None carries the host or any resolved address — those
 * stay in this process.
 *
 * @param error - Whatever the egress check rejected with.
 * @returns The typed refusal to return in place of running any `git` network command.
 */
export function toEgressRefusal(error: unknown): RepositoryUnreachableError {
  if (error instanceof EgressRefusal) {
    if (error.reason === 'insecure_transport') return new RemoteRequiresHttpsError();
    if (error.reason === 'credentials_in_url') return new RemoteUrlHasCredentialsError();
    if (error.reason === 'address_not_permitted') return new RemoteAddressNotPermittedError();
    if (error.reason === 'private_address') return new RemoteHostPrivateAddressError();
    if (error.reason === 'user_servers_disabled') return new UserDataCenterServersDisabledError();
    if (error.reason === 'not_bitbucket_server') return new NotBitbucketDataCenterServerError();
  }
  return isEgressPolicyRefusal(error) ? new RemoteHostNotAllowedError() : new RepositoryUnreachableError();
}

/**
 * Maps a failure from a single network fetch step to the fetch/preview error union — the same
 * reachability/credential classification the clone mapper performs, with a generic
 * `GitCommandFailedError` fallback. There is no non-fast-forward case: a fetch only ever updates a
 * remote-tracking ref, never a branch, so it can never be rejected the way a push can.
 *
 * @param error - The failure thrown by the underlying fetch invocation.
 * @returns The typed error the port surfaces for the failure.
 */
export function toFetchFailure(
  error: unknown,
): RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError {
  if (error instanceof GitProcessError) {
    if (error.networkFailureKind === 'unreachable') return new RepositoryUnreachableError();
    if (error.remoteRefusalKind === 'access-denied') return new RemoteAccessDeniedError();
    if (error.networkFailureKind === 'authentication-failed') return new AuthenticationFailedError();
  }
  return new GitCommandFailedError('The repository could not be fetched.');
}

/**
 * Reports whether `relativePath` names project content inside `workingDirectory` — checked BEFORE any
 * byte is written, read or removed on behalf of a caller-supplied path. It fails closed: an absolute
 * path, one that walks out via `..`, one git would not write that way, and one that leads into `.git`
 * or `.collab` are all refused (see the domain's `isProjectContentPath`). The working tree holds git's
 * own metadata and the collaboration state too, so staying inside it is not enough.
 *
 * @param workingDirectory - The working tree root the path must stay inside.
 * @param relativePath - The caller-supplied path to validate.
 * @returns True when the path names project content, false otherwise.
 */
export function staysInsideWorkingTree(workingDirectory: string, relativePath: string): boolean {
  if (path.isAbsolute(relativePath) || !isProjectContentPath(relativePath)) return false;
  const resolved = path.resolve(workingDirectory, relativePath);
  const relativeToRoot = path.relative(workingDirectory, resolved);
  return !escapesWorkingRoot(relativeToRoot);
}

/**
 * Whether a path already made relative to the working root walks OUT of it. A leading `..` must be a
 * whole path SEGMENT (`..` itself, or `../…`): a bare `startsWith('..')` also rejects an innocent
 * root-level filename that merely begins with two dots (e.g. `..config.adoc`), which resolves safely
 * inside the tree. An absolute result escapes too.
 *
 * @param relativeToRoot - A path already made relative to the working root.
 * @returns True when the relative path walks out of the working root.
 */
export function escapesWorkingRoot(relativeToRoot: string): boolean {
  return relativeToRoot === '..' || relativeToRoot.startsWith(`..${path.sep}`) || path.isAbsolute(relativeToRoot);
}

/**
 * Whether a ref exists in the repository.
 *
 * @param cwd - The working tree.
 * @param reference - The ref's full name.
 * @returns False as well when the repository can not be read.
 */
export async function referenceExists(cwd: string, reference: string): Promise<boolean> {
  return runGitCommand(cwd, { command: 'show-ref', flags: ['--verify', '--quiet'], positionals: [reference] })
    .then(() => true)
    .catch(() => false);
}

/**
 * Refuses a revision whose tree holds a path inside `.git` or `.collab` (in any spelling a file system
 * may treat as the same): landing it would write into the platform's own metadata. Called before an
 * import, pull, branch switch or connect writes anything.
 *
 * @param cwd - The repository.
 * @param revision - The commit or tree about to be brought in.
 * @throws {RepositoryHasReservedNamesError} Naming the offending paths.
 * @throws {GitProcessError} If the tree can not be read.
 */
export async function refuseReservedNames(cwd: string, revision: string): Promise<void> {
  const { stdout } = await runGitCommand(cwd, {
    command: 'ls-tree',
    flags: ['-r', '-z', '--name-only', '--full-tree'],
    positionals: [revision],
  });
  const reserved = stdout.split('\0').filter((entry) => entry.length > 0 && hasReservedMetadataSegment(entry));
  if (reserved.length > 0) throw new RepositoryHasReservedNamesError(reserved);
}

/**
 * Refuses a branch whose tree holds a reserved name ({@link refuseReservedNames}): the local branch, or
 * else `origin`'s. A branch that exists in neither has nothing to refuse.
 *
 * @param cwd - The repository.
 * @param branch - The branch's name.
 * @throws {RepositoryHasReservedNamesError} Naming the offending paths.
 * @throws {GitProcessError} If the tree can not be read.
 */
export async function refuseReservedNamesOnBranch(cwd: string, branch: string): Promise<void> {
  for (const reference of [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`]) {
    if (await referenceExists(cwd, reference)) {
      await refuseReservedNames(cwd, reference);
      return;
    }
  }
}

/**
 * Makes sure a local branch exists, creating it from `origin`'s branch of that name when only that does.
 *
 * @param cwd - The working tree.
 * @param branch - The branch's name.
 * @throws {GitCommandFailedError} If neither the project nor `origin` has such a branch.
 * @throws {GitProcessError} If git cannot create it.
 */
export async function ensureLocalBranch(cwd: string, branch: string): Promise<void> {
  if (await referenceExists(cwd, `refs/heads/${branch}`)) return;
  const remoteReference = `refs/remotes/origin/${branch}`;
  if (!(await referenceExists(cwd, remoteReference))) throw new GitCommandFailedError('The branch does not exist.');
  await runGitCommand(cwd, { command: 'branch', flags: ['--no-track'], positionals: [branch, remoteReference] });
}

/**
 * Checks out a branch: the local one, or else a new local branch at `origin`'s. `git checkout <name>`
 * alone would also take the name for a file, whose uncommitted changes it would throw away, and, when
 * only the remote branch exists, for a tag or a short commit hash, which leaves the project on no branch.
 *
 * @param cwd - The working tree.
 * @param branch - The branch's name.
 * @throws {GitCommandFailedError} If the project has no such branch.
 * @throws {GitProcessError} If git cannot check it out, which includes a file in the way that git ignores.
 */
export async function checkOutBranch(cwd: string, branch: string): Promise<void> {
  await ensureLocalBranch(cwd, branch);
  await runGitCommand(cwd, { command: 'checkout', flags: ['--no-overwrite-ignore'], positionals: [branch, '--'] });
}

/**
 * Extracts `git rev-parse`'s answer from its stdout, discarding the literal `--end-of-options`
 * line it echoes back verbatim as an unrecognized argument.
 *
 * Unlike most subcommands, `rev-parse` does not consume `runGitCommand`'s always-appended
 * `--end-of-options` disambiguator as pure option-parsing punctuation — it treats it as just
 * another argument it cannot resolve as a revision, and (by design, since `rev-parse` is meant to
 * echo back whatever a caller hands it) prints it back on its own line, in whatever position it
 * held in argv relative to the actual revision. Filtering out that one known literal, rather than
 * relying on its position, is robust to either ordering.
 *
 * @param stdout - The raw stdout of a single-revision `git rev-parse` invocation.
 * @returns The resolved revision, or an empty string if nothing else was printed.
 */
export function readRevParseAnswer(stdout: string): string {
  const answer = stdout
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0 && line !== '--end-of-options');
  return answer ?? '';
}

/**
 * Names the ref `HEAD` points at, whether or not it has a commit.
 *
 * @param cwd - The working tree.
 * @returns The ref's full name; null when `HEAD` is on no branch.
 */
export async function readHeadReference(cwd: string): Promise<string | null> {
  return runGitCommand(cwd, { command: 'symbolic-ref', flags: ['-q', 'HEAD'] })
    .then((output) => readRevParseAnswer(output.stdout) || null)
    .catch(() => null);
}

/**
 * Names the branch the project is on. `rev-parse --abbrev-ref HEAD` is no substitute: for a branch that
 * shares its name with a tag it answers `heads/<name>`, which names no branch anywhere else.
 *
 * @param cwd - The working tree.
 * @returns The branch's short name; null when `HEAD` is on no branch.
 */
export async function readCurrentBranch(cwd: string): Promise<string | null> {
  const reference = await readHeadReference(cwd);
  return reference !== null && reference.startsWith('refs/heads/') ? reference.slice('refs/heads/'.length) : null;
}

/**
 * Names the branch HEAD points at when that branch has no commit yet — the state a project is left
 * in by connecting it to an empty remote, until its first commit. Such a branch is real (it is what
 * the first commit and push will create) but nothing that resolves `HEAD` or the branch name as a
 * revision can see it: `rev-parse HEAD` and `rev-list <branch>` both fail.
 *
 * @param cwd - The working tree.
 * @returns The unborn branch's short name; null when HEAD is detached, its branch has a commit, or
 *   `cwd` is not a repository.
 */
export async function readUnbornBranch(cwd: string): Promise<string | null> {
  const reference = await readHeadReference(cwd);
  if (reference === null || !reference.startsWith('refs/heads/')) return null;
  const resolves = await runGitCommand(cwd, { command: 'rev-parse', flags: ['-q', '--verify'], positionals: [reference] })
    .then(() => true)
    .catch(() => false);
  return resolves ? null : reference.slice('refs/heads/'.length);
}

/**
 * Resolves the absolute path of a working tree's index file through `git rev-parse --git-path
 * index`, so a relocated git directory is honoured rather than assuming `.git/index`.
 *
 * @param cwd - The working tree.
 * @returns The index file's absolute path (the file itself need not exist yet).
 * @throws {GitProcessError} When `git` cannot answer (for example, `cwd` is not a repository).
 */
export async function locateIndexFile(cwd: string): Promise<string> {
  const output = await runGitCommand(cwd, { command: 'rev-parse', flags: ['--git-path', 'index'] });
  return path.resolve(cwd, readRevParseAnswer(output.stdout));
}

/**
 * The most bytes of path arguments one discard `git` call carries. Well under Linux's 2 MiB argument
 * limit, yet enough for tens of thousands of paths, so a discard is normally a single `checkout`.
 */
const PATH_ARGUMENT_BYTES = 1024 * 1024;

/**
 * The pathspec naming exactly one file or folder, whatever glob characters its name contains.
 *
 * @param filePath - A repository-relative path, or nothing.
 * @returns The pathspec, or an empty list without a path.
 */
export function literalPathspecs(filePath: string | undefined): string[] {
  return filePath === undefined || filePath.length === 0 ? [] : [`:(literal)${filePath}`];
}

/**
 * Groups paths into argument lists of at most {@link PATH_ARGUMENT_BYTES}, each path marked
 * `:(literal)` so a file named with glob characters names only itself.
 *
 * @param paths - Repository-relative paths.
 * @returns The argument lists, together naming every path once.
 */
export function literalPathspecBatches(paths: readonly string[]): string[][] {
  const batches: string[][] = [];
  let batch: string[] = [];
  let bytes = 0;
  for (const entry of paths) {
    const pathspec = `:(literal)${entry}`;
    const size = Buffer.byteLength(pathspec) + 1;
    if (batch.length > 0 && bytes + size > PATH_ARGUMENT_BYTES) {
      batches.push(batch);
      batch = [];
      bytes = 0;
    }
    batch.push(pathspec);
    bytes += size;
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}
