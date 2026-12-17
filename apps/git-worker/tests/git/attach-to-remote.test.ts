import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { AuthenticationFailedError, ProjectId } from '@asciidocollab/domain';
import { RealGitCommandRunner } from '../../src/git/git-command-runner.js';
import { type HostAddressResolver } from '../../src/git/egress-allowlist.js';
import {
  commitAll,
  createPushedLfsRepoPair,
  createTemporaryBareRemote,
  createTemporaryStorageRootWithUninitializedProject,
  createTemporaryWorkingTree,
  pushBranch,
  pushToOrigin,
} from '../helpers/temporary-git-repo.js';
import { startGitHttpServer, type GitHttpServer } from '../helpers/git-http-server.js';
import { createTestTemporaryDirectory } from '../helpers/temporary-directory.js';

const execFile = promisify(execFileCallback);

const USERNAME = 'x-access-token';
const TOKEN = 'attach-token-DO-NOT-LEAK-91c4';
const LOOPBACK_HOST = '127.0.0.1';
const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440088');
const AUTHOR = { name: 'Ada Editor', email: 'ada@example.com' };

/** Admits the loopback-bound test server through the egress gate (see initialize-and-publish.test.ts). */
const resolveToPublicAddress: HostAddressResolver = async () => [{ address: '93.184.216.34' }];

async function git(cwd: string, arguments_: string[]): Promise<string> {
  const result = await execFile('git', arguments_, { cwd });
  return result.stdout.trim();
}

/** A bare remote served over authenticated HTTP, optionally seeded with one commit on `main`. */
async function servedRemote(seeded: boolean): Promise<{ server: GitHttpServer; bare: string; seedTree: string | null }> {
  const bare = await createTemporaryBareRemote();
  let seedTree: string | null = null;
  if (seeded) {
    seedTree = await createTemporaryWorkingTree();
    await writeFile(path.join(seedTree, 'guide.adoc'), '= Guide\n\nFrom the remote.\n');
    await writeFile(path.join(seedTree, 'remote-only.adoc'), 'Only on the remote.\n');
    await commitAll(seedTree, 'remote history');
    await pushToOrigin(seedTree, bare);
  }
  const server = await startGitHttpServer({
    projectRoot: path.join(bare, '..'),
    requireAuth: { username: USERNAME, password: TOKEN },
  });
  return { server, bare, seedTree };
}

/** A project directory with no repository, holding the project's own files. */
async function unconnectedProject(): Promise<{ storageRoot: string; cwd: string }> {
  const storageRoot = await createTemporaryStorageRootWithUninitializedProject(PROJECT_ID.value, async (tree) => {
    await writeFile(path.join(tree, 'guide.adoc'), '= Guide\n\nEdited on the platform.\n');
    await writeFile(path.join(tree, 'notes.adoc'), 'Platform notes.\n');
    await mkdir(path.join(tree, '.collab'), { recursive: true });
    await writeFile(path.join(tree, '.collab', 'state.yjs'), 'internal');
  });
  return { storageRoot, cwd: path.join(storageRoot, PROJECT_ID.value) };
}

describe('RealGitCommandRunner.attachToRemote (real git, real served remote)', () => {
  let server: GitHttpServer | null = null;

  afterEach(async () => {
    await server?.close();
    server = null;
  });

  it('attaches to a remote branch with history, leaving every project file exactly as it was', async () => {
    const remote = await servedRemote(true);
    server = remote.server;
    const { storageRoot, cwd } = await unconnectedProject();
    const runner = new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress);

    const result = await runner.attachToRemote(PROJECT_ID, {
      remoteUrl: `${remote.server.url}/repo.git`,
      token: TOKEN,
      username: USERNAME,
      branch: 'main',
    });

    const remoteHead = await git(remote.bare, ['rev-parse', 'main']);
    expect(result).toEqual({ success: true, value: { branch: 'main', remoteHead } });
    expect(await git(cwd, ['rev-parse', 'HEAD'])).toBe(remoteHead);
    expect(await git(cwd, ['rev-parse', 'refs/remotes/origin/main'])).toBe(remoteHead);
    expect(await readFile(path.join(cwd, 'guide.adoc'), 'utf8')).toBe('= Guide\n\nEdited on the platform.\n');
    await expect(stat(path.join(cwd, 'remote-only.adoc'))).rejects.toMatchObject({ code: 'ENOENT' });

    const status = await runner.getStatus(PROJECT_ID);
    expect(status.success).toBe(true);
    if (!status.success) return;
    expect(status.value.currentBranch).toBe('main');
    const byPath = new Map(status.value.changes.map((change) => [change.path, change]));
    expect(byPath.get('guide.adoc')).toMatchObject({ changeType: 'modified' });
    expect(byPath.get('notes.adoc')).toMatchObject({ changeType: 'added' });
    expect(byPath.get('remote-only.adoc')).toMatchObject({ changeType: 'removed' });
    expect([...byPath.keys()].some((changedPath) => changedPath.startsWith('.collab'))).toBe(false);
  });

  it('can publish the project on top of the remote branch with an ordinary commit and push', async () => {
    const remote = await servedRemote(true);
    server = remote.server;
    const { storageRoot } = await unconnectedProject();
    const runner = new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress);
    const remoteUrl = `${remote.server.url}/repo.git`;
    const before = await git(remote.bare, ['rev-parse', 'main']);

    await runner.attachToRemote(PROJECT_ID, { remoteUrl, token: TOKEN, username: USERNAME, branch: 'main' });
    await runner.stage(PROJECT_ID, ['guide.adoc', 'notes.adoc']);
    const commit = await runner.commit(PROJECT_ID, { message: 'Publish the project', author: AUTHOR, flush: [] });
    expect(commit.success).toBe(true);
    const pushed = await runner.push(PROJECT_ID, { remoteUrl, token: TOKEN, username: USERNAME, branch: 'main' });

    expect(pushed.success).toBe(true);
    expect(await git(remote.bare, ['rev-parse', 'main~1'])).toBe(before);
    expect(await git(remote.bare, ['show', 'main:notes.adoc'])).toBe('Platform notes.');
  });

  it('starts an unborn branch on an empty remote, every project file untracked', async () => {
    const remote = await servedRemote(false);
    server = remote.server;
    const { storageRoot, cwd } = await unconnectedProject();
    const runner = new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress);

    const result = await runner.attachToRemote(PROJECT_ID, {
      remoteUrl: `${remote.server.url}/repo.git`,
      token: TOKEN,
      username: USERNAME,
      branch: 'main',
    });

    expect(result).toEqual({ success: true, value: { branch: 'main', remoteHead: null } });
    expect(await git(cwd, ['symbolic-ref', 'HEAD'])).toBe('refs/heads/main');
    const status = await runner.getStatus(PROJECT_ID);
    expect(status.success && status.value.changes.map((change) => change.path).toSorted()).toEqual([
      '.gitignore',
      'guide.adoc',
      'notes.adoc',
    ]);
  });

  it('reads the unborn branch as the current branch, unpublished and nothing ahead, before the first commit', async () => {
    const remote = await servedRemote(false);
    server = remote.server;
    const { storageRoot } = await unconnectedProject();
    const runner = new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress);
    await runner.attachToRemote(PROJECT_ID, {
      remoteUrl: `${remote.server.url}/repo.git`,
      token: TOKEN,
      username: USERNAME,
      branch: 'main',
    });

    expect(await runner.listBranches(PROJECT_ID)).toEqual({
      success: true,
      value: { current: 'main', branches: ['main'], remoteBranches: [] },
    });
    expect(await runner.getBehindAhead(PROJECT_ID, 'main')).toEqual({
      success: true,
      value: { behind: 0, ahead: 0, published: false },
    });
    const otherBranch = await runner.getBehindAhead(PROJECT_ID, 'drafts');
    expect(otherBranch.success).toBe(false);
  });

  it('connects a project that has no files yet, whose directory does not exist', async () => {
    const remote = await servedRemote(true);
    server = remote.server;
    const storageRoot = await createTestTemporaryDirectory('git-worker-test-storage-');
    const cwd = path.join(storageRoot, PROJECT_ID.value);
    const runner = new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress);

    const result = await runner.attachToRemote(PROJECT_ID, {
      remoteUrl: `${remote.server.url}/repo.git`,
      token: TOKEN,
      username: USERNAME,
      branch: 'main',
    });

    expect(result).toEqual({ success: true, value: { branch: 'main', remoteHead: await git(remote.bare, ['rev-parse', 'main']) } });
    expect(await git(cwd, ['symbolic-ref', 'HEAD'])).toBe('refs/heads/main');
  });

  it('starts an unborn branch when the remote does not have the chosen branch yet', async () => {
    const remote = await servedRemote(true);
    server = remote.server;
    const { storageRoot, cwd } = await unconnectedProject();
    const runner = new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress);

    const result = await runner.attachToRemote(PROJECT_ID, {
      remoteUrl: `${remote.server.url}/repo.git`,
      token: TOKEN,
      username: USERNAME,
      branch: 'drafts',
    });

    expect(result).toEqual({ success: true, value: { branch: 'drafts', remoteHead: null } });
    expect(await git(cwd, ['symbolic-ref', 'HEAD'])).toBe('refs/heads/drafts');
  });

  it('attaches to a non-default branch the remote has', async () => {
    const remote = await servedRemote(true);
    server = remote.server;
    if (remote.seedTree === null) throw new Error('seeded remote expected');
    await writeFile(path.join(remote.seedTree, 'draft.adoc'), 'Draft.\n');
    await commitAll(remote.seedTree, 'draft');
    await pushBranch(remote.seedTree, 'drafts');
    const { storageRoot, cwd } = await unconnectedProject();
    const runner = new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress);

    const result = await runner.attachToRemote(PROJECT_ID, {
      remoteUrl: `${remote.server.url}/repo.git`,
      token: TOKEN,
      username: USERNAME,
      branch: 'drafts',
    });

    const draftsHead = await git(remote.bare, ['rev-parse', 'drafts']);
    expect(result).toEqual({ success: true, value: { branch: 'drafts', remoteHead: draftsHead } });
    expect(await git(cwd, ['rev-parse', 'HEAD'])).toBe(draftsHead);
  });

  it("tracks the remote's own default branch when none is chosen, even when it is not main", async () => {
    const remote = await servedRemote(true);
    server = remote.server;
    if (remote.seedTree === null) throw new Error('seeded remote expected');
    await pushBranch(remote.seedTree, 'trunk');
    await git(remote.bare, ['symbolic-ref', 'HEAD', 'refs/heads/trunk']);
    const { storageRoot, cwd } = await unconnectedProject();
    const runner = new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress);

    const result = await runner.attachToRemote(PROJECT_ID, {
      remoteUrl: `${remote.server.url}/repo.git`,
      token: TOKEN,
      username: USERNAME,
    });

    const trunkHead = await git(remote.bare, ['rev-parse', 'trunk']);
    expect(result).toEqual({ success: true, value: { branch: 'trunk', remoteHead: trunkHead } });
    expect(await git(cwd, ['symbolic-ref', 'HEAD'])).toBe('refs/heads/trunk');
  });

  it('starts main on an empty remote when no branch is chosen', async () => {
    const remote = await servedRemote(false);
    server = remote.server;
    const { storageRoot, cwd } = await unconnectedProject();
    const runner = new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress);

    const result = await runner.attachToRemote(PROJECT_ID, {
      remoteUrl: `${remote.server.url}/repo.git`,
      token: TOKEN,
      username: USERNAME,
    });

    expect(result).toEqual({ success: true, value: { branch: 'main', remoteHead: null } });
    expect(await git(cwd, ['symbolic-ref', 'HEAD'])).toBe('refs/heads/main');
  });

  it('re-points a project that was connected before at the new remote, files untouched', async () => {
    const remote = await servedRemote(true);
    server = remote.server;
    const { storageRoot, cwd } = await unconnectedProject();
    await git(cwd, ['init', '-q', '-b', 'main']);
    await git(cwd, ['remote', 'add', 'origin', 'https://old.example/old.git']);
    const runner = new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress);
    const remoteUrl = `${remote.server.url}/repo.git`;

    const result = await runner.attachToRemote(PROJECT_ID, { remoteUrl, token: TOKEN, username: USERNAME, branch: 'main' });

    expect(result.success).toBe(true);
    expect(await git(cwd, ['remote', 'get-url', 'origin'])).toBe(remoteUrl);
    expect(await readFile(path.join(cwd, 'notes.adoc'), 'utf8')).toBe('Platform notes.\n');
  });

  it('keeps the commits a re-pointed branch held reachable under a recovery reference', async () => {
    const remote = await servedRemote(true);
    server = remote.server;
    const { storageRoot, cwd } = await unconnectedProject();
    await git(cwd, ['init', '-q', '-b', 'main']);
    await git(cwd, ['remote', 'add', 'origin', 'https://old.example/old.git']);
    await git(cwd, ['add', 'notes.adoc']);
    await git(cwd, ['-c', 'user.name=Old', '-c', 'user.email=old@example.com', 'commit', '-q', '-m', 'never pushed']);
    const unpushed = await git(cwd, ['rev-parse', 'HEAD']);
    const runner = new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress);

    const result = await runner.attachToRemote(PROJECT_ID, {
      remoteUrl: `${remote.server.url}/repo.git`,
      token: TOKEN,
      username: USERNAME,
      branch: 'main',
    });

    expect(result.success).toBe(true);
    expect(await git(cwd, ['rev-parse', 'refs/heads/main'])).toBe(await git(remote.bare, ['rev-parse', 'main']));
    const listing = await git(cwd, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/adc/undo/']);
    const handles = listing.split('\n');
    expect(handles).toHaveLength(1);
    expect(handles[0]).toMatch(/^refs\/adc\/undo\/[0-9a-f-]{36} /);
    expect(handles[0]?.endsWith(` ${unpushed}`)).toBe(true);
  });

  it('pins no recovery reference when the re-pointed branch held nothing the remote lacks', async () => {
    const remote = await servedRemote(true);
    server = remote.server;
    const { storageRoot, cwd } = await unconnectedProject();
    await git(cwd, ['init', '-q', '-b', 'main']);
    await git(cwd, ['fetch', '-q', remote.bare, 'main']);
    await git(cwd, ['update-ref', 'refs/heads/main', 'FETCH_HEAD']);
    const runner = new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress);

    const result = await runner.attachToRemote(PROJECT_ID, {
      remoteUrl: `${remote.server.url}/repo.git`,
      token: TOKEN,
      username: USERNAME,
      branch: 'main',
    });

    expect(result.success).toBe(true);
    expect(await git(cwd, ['for-each-ref', 'refs/adc/undo/'])).toBe('');
  });

  it('refuses a rejected token and leaves no repository behind', async () => {
    const remote = await servedRemote(true);
    server = remote.server;
    const { storageRoot, cwd } = await unconnectedProject();
    const runner = new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress);

    const result = await runner.attachToRemote(PROJECT_ID, {
      remoteUrl: `${remote.server.url}/repo.git`,
      token: 'wrong-token',
      username: USERNAME,
      branch: 'main',
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(AuthenticationFailedError);
    await expect(stat(path.join(cwd, '.git'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(path.join(cwd, '.gitignore'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(path.join(cwd, 'guide.adoc'), 'utf8')).toBe('= Guide\n\nEdited on the platform.\n');
  });
});

describe('RealGitCommandRunner.attachToRemote on a remote that tracks files with Large File Storage (real git-lfs)', () => {
  let server: GitHttpServer | null = null;

  afterEach(async () => {
    await server?.close();
    server = null;
  });

  async function attachToLfsRemote(seed: (tree: string, content: Buffer) => Promise<void>, serveObjects = true) {
    const fixture = await createPushedLfsRepoPair();
    server = await startGitHttpServer({
      projectRoot: fixture.remoteProjectRoot,
      requireAuth: { username: USERNAME, password: TOKEN },
      lfsObjects: serveObjects ? fixture.lfsObjects : new Map(),
    });
    const storageRoot = await createTemporaryStorageRootWithUninitializedProject(PROJECT_ID.value, async (tree) => {
      await writeFile(path.join(tree, 'index.adoc'), '= Handbook\n');
      await seed(tree, fixture.content);
    });
    const runner = new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress);
    const result = await runner.attachToRemote(PROJECT_ID, {
      remoteUrl: `${server.url}/repo.git`,
      token: TOKEN,
      username: USERNAME,
      branch: 'main',
    });
    return { fixture, runner, result, cwd: path.join(storageRoot, PROJECT_ID.value), served: server.lfsObjectsServed };
  }

  it('reads a project file equal to the tracked object as unchanged, and never writes a pointer', async () => {
    const { fixture, runner, result, cwd } = await attachToLfsRemote(async (tree, content) => {
      await mkdir(path.join(tree, 'assets'), { recursive: true });
      await writeFile(path.join(tree, 'assets', 'diagram.bin'), content);
    });

    expect(result.success).toBe(true);
    const onDisk = await readFile(path.join(cwd, fixture.lfsPath));
    expect(onDisk.equals(fixture.content)).toBe(true);
    const status = await runner.getStatus(PROJECT_ID);
    expect(status.success).toBe(true);
    if (status.success) expect(status.value.changes.map((change) => change.path)).not.toContain(fixture.lfsPath);
  });

  it('commits an edited tracked file as an LFS pointer, not as its raw bytes', async () => {
    const { fixture, runner, result, cwd } = await attachToLfsRemote(async (tree) => {
      await mkdir(path.join(tree, 'assets'), { recursive: true });
      await writeFile(path.join(tree, 'assets', 'diagram.bin'), Buffer.from('a newer diagram\u0000', 'latin1'));
    });
    expect(result.success).toBe(true);

    await runner.stage(PROJECT_ID, [fixture.lfsPath]);
    const commit = await runner.commit(PROJECT_ID, { message: 'Update the diagram', author: AUTHOR, flush: [] });

    expect(commit.success).toBe(true);
    expect(await git(cwd, ['cat-file', '-p', `HEAD:${fixture.lfsPath}`])).toMatch(/^version https:\/\/git-lfs\.github\.com\/spec\/v1\n/);
  });

  it('downloads the tracked objects, so restoring a file the project lacks writes its content, not its pointer', async () => {
    const { fixture, result, cwd, served } = await attachToLfsRemote(async () => {});
    expect(result.success).toBe(true);
    await expect(stat(path.join(cwd, fixture.lfsPath))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(served).toEqual([...fixture.lfsObjects.keys()]);

    // Offline: no credential, no network — the object must already be in the local LFS store.
    await execFile('git', ['checkout', '--', fixture.lfsPath], {
      cwd,
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' },
    });

    const restored = await readFile(path.join(cwd, fixture.lfsPath));
    expect(restored.equals(fixture.content)).toBe(true);
  });

  it('fails, leaving no repository behind, when the tracked objects cannot be downloaded', async () => {
    const { result, cwd } = await attachToLfsRemote(async () => {}, false);

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.message).toBe('Large file storage objects for this repository could not be retrieved.');
    await expect(stat(path.join(cwd, '.git'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(path.join(cwd, 'index.adoc'), 'utf8')).toBe('= Handbook\n');
  });

  it('puts a repository the project already had back as it was when connecting it fails', async () => {
    const before = { commit: '', index: '' };
    const { result, cwd } = await attachToLfsRemote(async (tree) => {
      await git(tree, ['init', '-q', '-b', 'main']);
      await git(tree, ['remote', 'add', 'origin', 'https://old.example/old.git']);
      await git(tree, ['add', 'index.adoc']);
      await git(tree, ['-c', 'user.name=Old', '-c', 'user.email=old@example.com', 'commit', '-q', '-m', 'earlier work']);
      await git(tree, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
      await git(tree, ['update-ref', 'refs/remotes/origin/drafts', 'HEAD']);
      before.commit = await git(tree, ['rev-parse', 'HEAD']);
      before.index = await git(tree, ['ls-files', '-s']);
    }, false);

    expect(result.success).toBe(false);
    expect(await git(cwd, ['remote', 'get-url', 'origin'])).toBe('https://old.example/old.git');
    expect(await git(cwd, ['symbolic-ref', 'HEAD'])).toBe('refs/heads/main');
    expect(await git(cwd, ['rev-parse', 'refs/heads/main'])).toBe(before.commit);
    expect(await git(cwd, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/remotes/origin/'])).toBe(
      [`refs/remotes/origin/drafts ${before.commit}`, `refs/remotes/origin/main ${before.commit}`].join('\n'),
    );
    expect(await git(cwd, ['ls-files', '-s'])).toBe(before.index);
    expect(await readFile(path.join(cwd, 'index.adoc'), 'utf8')).toBe('= Handbook\n');
  });
});
