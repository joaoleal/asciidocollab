import { execFile as execFileCallback } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createTestTemporaryDirectory } from './temporary-directory.js';

const execFile = promisify(execFileCallback);

/** Runs a plain `git` command for test setup — NOT the security-hardened wrapper under test. */
async function git(cwd: string, arguments_: string[]): Promise<void> {
  await execFile('git', arguments_, { cwd });
}

/**
 * Creates a temporary git working tree, initialized on branch `main` with a test author
 * configured. Test-only setup helper — uses plain `git`, not `runGitCommand`.
 *
 * @returns The absolute path to the new working tree.
 */
export async function createTemporaryWorkingTree(): Promise<string> {
  const directory = await createTestTemporaryDirectory('git-worker-test-tree-');
  await git(directory, ['init', '-q', '-b', 'main', '.']);
  await git(directory, ['config', 'user.email', 'test@example.com']);
  await git(directory, ['config', 'user.name', 'Test']);
  return directory;
}

/**
 * Creates a fresh temporary `storageRoot` directory and initializes a git working tree at
 * `<storageRoot>/<projectId>/` — the exact layout `RealGitCommandRunner` resolves via
 * `resolveWorkingTreePath`.
 *
 * @param projectId - The project id whose working tree segment to create.
 * @returns The storage root directory (NOT the working tree itself).
 */
export async function createTemporaryStorageRootWithProject(projectId: string): Promise<string> {
  const storageRoot = await createTestTemporaryDirectory('git-worker-test-storage-');
  const workingTree = path.join(storageRoot, projectId);
  await mkdir(workingTree, { recursive: true });
  await git(workingTree, ['init', '-q', '-b', 'main', '.']);
  await git(workingTree, ['config', 'user.email', 'test@example.com']);
  await git(workingTree, ['config', 'user.name', 'Test']);
  return storageRoot;
}

/**
 * Creates a temporary bare git repository, suitable as a local "remote" for clone/fetch/push
 * tests.
 *
 * @returns The absolute path to the new bare repository.
 */
export async function createTemporaryBareRemote(): Promise<string> {
  const parent = await createTestTemporaryDirectory('git-worker-test-remote-');
  const bareDirectory = path.join(parent, 'repo.git');
  await mkdir(bareDirectory, { recursive: true });
  await git(bareDirectory, ['init', '-q', '--bare']);
  await git(bareDirectory, ['config', 'http.receivepack', 'true']);
  return bareDirectory;
}

/**
 * Creates a temporary bare git repository exactly like {@link createTemporaryBareRemote}, except
 * it leaves `http.receivepack` at git's own default (`false`) — smart-HTTP push is refused, while
 * `ls-remote`/clone/fetch (which only need `upload-pack`) still work. Used to simulate a
 * read-only/rejecting remote for a forced push-failure test.
 *
 * @returns The absolute path to the new bare repository.
 */
export async function createTemporaryReadOnlyBareRemote(): Promise<string> {
  const parent = await createTestTemporaryDirectory('git-worker-test-remote-readonly-');
  const bareDirectory = path.join(parent, 'repo.git');
  await mkdir(bareDirectory, { recursive: true });
  await git(bareDirectory, ['init', '-q', '--bare']);
  return bareDirectory;
}

/**
 * Creates a fresh temporary `storageRoot` directory with a project working-tree directory at
 * `<storageRoot>/<projectId>/` that is a PLAIN directory — never `git init`-ed — mirroring a
 * project that has never been git-managed. `seed` writes whatever project files should already be
 * there before a test's `initializeAndPublish` call runs.
 *
 * @param projectId - The project id whose working-tree segment to create.
 * @param seed - Writes the project's pre-existing files into the working tree.
 * @returns The storage root directory (NOT the working tree itself).
 */
export async function createTemporaryStorageRootWithUninitializedProject(
  projectId: string,
  seed: (workingTree: string) => Promise<void>,
): Promise<string> {
  const storageRoot = await createTestTemporaryDirectory('git-worker-test-storage-nogit-');
  const workingTree = path.join(storageRoot, projectId);
  await mkdir(workingTree, { recursive: true });
  await seed(workingTree);
  return storageRoot;
}

/**
 * Writes a file's content and creates a commit for it in one step (test setup helper).
 *
 * @param workingTree - The working tree to commit into.
 * @param message - The commit message.
 */
export async function commitAll(workingTree: string, message: string): Promise<void> {
  await git(workingTree, ['add', '-A']);
  await git(workingTree, ['commit', '-q', '-m', message]);
}

/**
 * Adds `origin` pointing at `remotePath` and pushes the current branch to it as `main`, then
 * points the bare remote's own `HEAD` at that branch.
 *
 * The fix-up matters: `git init --bare` sets a bare repository's `HEAD` symbolic ref to whatever
 * `init.defaultBranch` names (commonly `master`), regardless of what branch is later pushed into
 * it — unlike a real hosting provider, which always keeps `HEAD` pointed at the actual default
 * branch. Left uncorrected, cloning this fixture would report "remote HEAD refers to nonexistent
 * ref" and check out nothing at all.
 *
 * @param workingTree - The working tree to push from.
 * @param remotePath - The bare repository to push to.
 */
export async function pushToOrigin(workingTree: string, remotePath: string): Promise<void> {
  await git(workingTree, ['remote', 'add', 'origin', remotePath]);
  await git(workingTree, ['push', '-q', 'origin', 'HEAD:refs/heads/main']);
  await git(remotePath, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
}

/**
 * Pushes the working tree's current `HEAD` as an additional branch to an already-configured
 * `origin` remote (see {@link pushToOrigin} / {@link createPushedRepoPair}), without touching the
 * remote's `HEAD` — used to give a test fixture a second, non-default branch.
 *
 * @param workingTree - The working tree to push from (with `origin` already configured).
 * @param branch - The branch name to push and create on the remote.
 */
export async function pushBranch(workingTree: string, branch: string): Promise<void> {
  await git(workingTree, ['push', '-q', 'origin', `HEAD:refs/heads/${branch}`]);
}

/**
 * Builds a working tree with one commit, pushed to a fresh bare remote — the common fixture
 * shared by the credential and redirect integration tests.
 *
 * @returns The working tree path and the bare remote's project-root directory (its parent, for
 *   `GIT_PROJECT_ROOT`) and repo name.
 */
export async function createPushedRepoPair(): Promise<{
  workingTree: string;
  remotePath: string;
  remoteProjectRoot: string;
}> {
  const workingTree = await createTemporaryWorkingTree();
  const remotePath = await createTemporaryBareRemote();

  await writeFile(path.join(workingTree, 'f.txt'), 'hello\n');
  await commitAll(workingTree, 'init');
  await pushToOrigin(workingTree, remotePath);

  return { workingTree, remotePath, remoteProjectRoot: path.join(remotePath, '..') };
}

/** A remote whose history tracks one file with Git LFS, and the object the LFS server must serve. */
export interface PushedLfsRepoPair {
  /** The bare remote's project-root directory (its parent, for `GIT_PROJECT_ROOT`). */
  readonly remoteProjectRoot: string;
  /** The LFS-tracked path, relative to the repository root. */
  readonly lfsPath: string;
  /** The tracked file's real content — what a smudged working tree must hold. */
  readonly content: Buffer;
  /** The pointer text committed in its place — what must never be left in a working tree. */
  readonly pointer: string;
  /**
   * The object's SHA-256 oid, mapped to its content, for `startGitHttpServer`'s `lfsObjects`. Mutable
   * so a test that later pushes another LFS object to the remote ({@link pushLfsCommit}) can make the
   * running server serve it too.
   */
  readonly lfsObjects: Map<string, Buffer>;
  /** The bare remote repository itself. */
  readonly remotePath: string;
}

/**
 * Builds a remote whose `main` tracks `assets/diagram.bin` with Git LFS: `.gitattributes` declares
 * the filter and the commit holds the pointer file, written directly so the fixture needs no LFS
 * server of its own. The object itself exists only in the returned map, which the test serves.
 *
 * @returns The remote, the tracked path, its content and pointer, and the object map.
 */
export async function createPushedLfsRepoPair(): Promise<PushedLfsRepoPair> {
  const workingTree = await createTemporaryWorkingTree();
  const remotePath = await createTemporaryBareRemote();
  const content = Buffer.from(`binary diagram bytes ${'\u0000\u00FF'.repeat(64)}\n`, 'latin1');
  const oid = createHash('sha256').update(content).digest('hex');
  const pointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${oid}\nsize ${content.length}\n`;
  const lfsPath = 'assets/diagram.bin';

  await writeFile(path.join(workingTree, '.gitattributes'), '*.bin filter=lfs diff=lfs merge=lfs -text\n');
  await writeFile(path.join(workingTree, 'index.adoc'), '= Handbook\n');
  await mkdir(path.join(workingTree, 'assets'), { recursive: true });
  await writeFile(path.join(workingTree, lfsPath), pointer);
  // Without the developer's global/system config: an installed git-lfs would otherwise run its
  // filter and pre-push hook here and try to upload an object this fixture never stores.
  await gitWithoutUserConfig(workingTree, ['add', '-A']);
  await gitWithoutUserConfig(workingTree, ['commit', '-q', '-m', 'track a diagram with LFS']);
  await gitWithoutUserConfig(workingTree, ['push', '-q', remotePath, 'HEAD:refs/heads/main']);
  await git(remotePath, ['symbolic-ref', 'HEAD', 'refs/heads/main']);

  return {
    remoteProjectRoot: path.join(remotePath, '..'),
    lfsPath,
    content,
    pointer,
    lfsObjects: new Map([[oid, content]]),
    remotePath,
  };
}

/** The LFS pointer text for `content`, and the oid it names. */
function lfsPointerFor(content: Buffer): { oid: string; pointer: string } {
  const oid = createHash('sha256').update(content).digest('hex');
  return { oid, pointer: `version https://git-lfs.github.com/spec/v1\noid sha256:${oid}\nsize ${content.length}\n` };
}

/**
 * Adds one commit to `branch` of an LFS fixture's remote that writes `filePath` as an LFS pointer to
 * `content`, branching from `main` when `branch` does not exist yet, and registers the object in the
 * fixture's map so a server started with it serves the new object as well.
 *
 * @param fixture - The remote built by {@link createPushedLfsRepoPair}.
 * @param branch - The remote branch to commit on.
 * @param filePath - The LFS-tracked path to write (must match the fixture's `*.bin` pattern).
 * @param content - The file's real content; only its pointer is committed.
 * @returns The new object's oid.
 */
export async function pushLfsCommit(
  fixture: PushedLfsRepoPair,
  branch: string,
  filePath: string,
  content: Buffer,
): Promise<string> {
  const scratch = await createTestTemporaryDirectory('git-worker-test-lfs-commit-');
  await gitWithoutUserConfig(scratch, ['clone', '-q', '--no-checkout', fixture.remotePath, 'tree']);
  const tree = path.join(scratch, 'tree');
  const remoteBranches = await execFile('git', ['branch', '-r'], { cwd: tree });
  const start = remoteBranches.stdout.includes(`origin/${branch}`) ? `origin/${branch}` : 'origin/main';
  await gitWithoutUserConfig(tree, ['checkout', '-q', '-B', branch, start]);
  const { oid, pointer } = lfsPointerFor(content);
  await mkdir(path.dirname(path.join(tree, filePath)), { recursive: true });
  await writeFile(path.join(tree, filePath), pointer);
  await gitWithoutUserConfig(tree, ['add', '-A']);
  await gitWithoutUserConfig(tree, [
    '-c', 'user.name=Remote Author', '-c', 'user.email=remote@example.com', 'commit', '-q', '-m', `add ${filePath}`,
  ]);
  await gitWithoutUserConfig(tree, ['push', '-q', 'origin', `HEAD:refs/heads/${branch}`]);
  fixture.lfsObjects.set(oid, content);
  return oid;
}

/** Plain `git` that reads neither the global nor the system config (so no LFS filter or hook). */
async function gitWithoutUserConfig(cwd: string, arguments_: string[]): Promise<void> {
  await execFile('git', arguments_, { cwd, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
}
