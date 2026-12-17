import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { access, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ProjectId } from '@asciidocollab/domain';
import { RealGitCommandRunner } from '../../src/git/git-command-runner.js';
import { type HostAddressResolver } from '../../src/git/egress-allowlist.js';
import {
  commitAll,
  createTemporaryBareRemote,
  createTemporaryReadOnlyBareRemote,
  createTemporaryStorageRootWithProject,
  createTemporaryStorageRootWithUninitializedProject,
} from '../helpers/temporary-git-repo.js';
import { startGitHttpServer, type GitHttpServer } from '../helpers/git-http-server.js';
import { createTestTemporaryDirectory } from '../helpers/temporary-directory.js';
import { COMMIT_AUTHOR } from '../helpers/commit-author.js';

const execFile = promisify(execFileCallback);

/** The out-of-band credential the served remote demands (its username is git-worker's fixed one). */
const USERNAME = 'x-access-token';
const TOKEN = 'super-secret-initialize-token-DO-NOT-LEAK-6b2c';

/** The loopback host the test git-HTTP server binds to; allowlisted so the egress gate admits it. */
const LOOPBACK_HOST = '127.0.0.1';

/**
 * A {@link HostAddressResolver} that answers every lookup with a fixed public IP literal, so the
 * egress gate admits the loopback-bound test server (whose real `127.0.0.1` address the gate would
 * otherwise reject as private). Git itself still connects to the URL's real loopback address — the
 * documented, accepted check-time-versus-connect-time window.
 */
const resolveToPublicAddress: HostAddressResolver = async () => [{ address: '93.184.216.34' }];

/** Reads the tip commit a ref resolves to in the working tree (test assertion helper, plain `git`). */
async function readReference(cwd: string, reference: string): Promise<string> {
  const result = await execFile('git', ['rev-parse', reference], { cwd });
  return result.stdout.trim();
}

describe('RealGitCommandRunner.initializeAndPublish (real git, real served remote)', () => {
  let server: GitHttpServer;

  afterEach(async () => {
    await server.close();
  });

  it('publishes a project that has no files yet, whose directory does not exist', async () => {
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440078');
    const storageRoot = await createTestTemporaryDirectory('git-worker-test-storage-');
    const bareRemote = await createTemporaryBareRemote();
    server = await startGitHttpServer({
      projectRoot: path.join(bareRemote, '..'),
      requireAuth: { username: USERNAME, password: TOKEN },
    });

    const runner = new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress);
    const result = await runner.initializeAndPublish(projectId, {
      author: COMMIT_AUTHOR,
      remoteUrl: `${server.url}/repo.git`,
      token: TOKEN, username: USERNAME,
      branch: 'main',
    });

    expect(result.success).toBe(true);
    const published = await execFile('git', ['rev-parse', 'main'], { cwd: bareRemote });
    expect(published.stdout.trim()).toBe(await readReference(path.join(storageRoot, projectId.value), 'HEAD'));
    const people = await execFile('git', ['log', '-1', '--format=%an <%ae>|%cn <%ce>', 'main'], { cwd: bareRemote });
    expect(people.stdout.trim()).toBe('Ada Editor <ada@example.com>|Ada Editor <ada@example.com>');
  });

  it('creates the refs/remotes/origin/<branch> tracking ref at the pushed HEAD after publishing', async () => {
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440077');
    const storageRoot = await createTemporaryStorageRootWithUninitializedProject(projectId.value, async (workingTree) => {
      await writeFile(path.join(workingTree, 'document.adoc'), '= Title\n\nBody.\n');
    });
    const cwd = path.join(storageRoot, projectId.value);

    const bareRemote = await createTemporaryBareRemote();
    server = await startGitHttpServer({
      projectRoot: path.join(bareRemote, '..'),
      requireAuth: { username: USERNAME, password: TOKEN },
    });

    const runner = new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress);
    const result = await runner.initializeAndPublish(projectId, {
      author: COMMIT_AUTHOR,
      remoteUrl: `${server.url}/repo.git`,
      token: TOKEN, username: USERNAME,
      branch: 'main',
    });

    expect(result.success).toBe(true);

    // The regression: a bare `git push` uploads the commit but never creates the local
    // remote-tracking ref, so `getBehindAhead` (comparing main...refs/remotes/origin/main) fails
    // with "unknown revision" until the periodic background fetch first runs. initializeAndPublish
    // now creates that ref itself, pointing at the just-pushed HEAD.
    const trackingReference = await readReference(cwd, 'refs/remotes/origin/main');
    const localHead = await readReference(cwd, 'HEAD');
    expect(trackingReference).toBe(localHead);

    // `show-ref --verify` fails non-zero if the exact ref does not exist — proves it is a real ref,
    // not just something `rev-parse` happened to resolve by another rule.
    await expect(execFile('git', ['show-ref', '--verify', 'refs/remotes/origin/main'], { cwd })).resolves.toBeDefined();

    // The concrete payoff: getBehindAhead (which reads main...refs/remotes/origin/main) now RESOLVES
    // immediately instead of erroring with "unknown revision" until the background fetch runs. Right
    // after publish the pushed HEAD is exactly origin/main, so the truthful count is 0/0.
    const behindAhead = await runner.getBehindAhead(projectId, 'main');
    expect(behindAhead).toEqual({ success: true, value: { behind: 0, ahead: 0, published: true } });
  });
});

describe('RealGitCommandRunner.initializeAndPublish of a project that was connected before', () => {
  const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440079');
  const UNDO_REFERENCE = 'refs/adc/undo/550e8400-e29b-41d4-a716-446655440179';
  let server: GitHttpServer | null = null;

  afterEach(async () => {
    await server?.close();
    server = null;
  });

  async function git(cwd: string, ...parameters: string[]): Promise<string> {
    const { stdout } = await execFile('git', parameters, { cwd });
    return stdout.trim();
  }

  /** A project with two commits, an undo point, a previous remote, one staged and one unstaged change. */
  async function connectedBefore(remote: string) {
    const storageRoot = await createTemporaryStorageRootWithProject(PROJECT_ID.value);
    const cwd = path.join(storageRoot, PROJECT_ID.value);
    await writeFile(path.join(cwd, 'document.adoc'), '= One\n');
    await commitAll(cwd, 'first');
    await git(cwd, 'update-ref', UNDO_REFERENCE, 'HEAD');
    await writeFile(path.join(cwd, 'document.adoc'), '= Two\n');
    await commitAll(cwd, 'second');
    await git(cwd, 'remote', 'add', 'origin', 'https://old.example.com/handbook.git');
    await git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    await git(cwd, 'update-ref', 'refs/remotes/origin/old-topic', 'HEAD');
    await writeFile(path.join(cwd, 'document.adoc'), '= Three\n');
    await git(cwd, 'add', 'document.adoc');
    await writeFile(path.join(cwd, 'notes.adoc'), 'not committed\n');

    server = await startGitHttpServer({
      projectRoot: path.join(remote, '..'),
      requireAuth: { username: USERNAME, password: TOKEN },
    });
    const runner = new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress);
    const remoteUrl = `${server.url}/repo.git`;
    const publish = (branch?: string) =>
      runner.initializeAndPublish(PROJECT_ID, { author: COMMIT_AUTHOR, remoteUrl, token: TOKEN, username: USERNAME, branch });
    return { cwd, publish, remoteUrl, secondCommit: await git(cwd, 'rev-parse', 'HEAD') };
  }

  it('keeps the whole history when the push fails', async () => {
    const { cwd, publish, secondCommit } = await connectedBefore(await createTemporaryReadOnlyBareRemote());
    const referencesBefore = await git(cwd, 'for-each-ref');
    const statusBefore = await git(cwd, 'status', '--porcelain', '--', 'document.adoc', 'notes.adoc');

    const result = await publish('published');

    expect(result.success).toBe(false);
    await expect(access(path.join(cwd, '.git'))).resolves.toBeUndefined();
    expect(await git(cwd, 'for-each-ref')).toBe(referencesBefore);
    expect(await git(cwd, 'symbolic-ref', 'HEAD')).toBe('refs/heads/main');
    expect(await git(cwd, 'rev-parse', 'HEAD')).toBe(secondCommit);
    expect(await git(cwd, 'status', '--porcelain', '--', 'document.adoc', 'notes.adoc')).toBe(statusBefore);
    expect(await git(cwd, 'remote', 'get-url', 'origin')).toBe('https://old.example.com/handbook.git');
    expect(await readFile(path.join(cwd, 'document.adoc'), 'utf8')).toBe('= Three\n');
  });

  it('publishes the history it has, with the files not committed yet on top, and forgets the old remote', async () => {
    const remote = await createTemporaryBareRemote();
    const { cwd, publish, remoteUrl, secondCommit } = await connectedBefore(remote);

    const result = await publish('main');

    expect(result).toEqual({
      success: true,
      value: { defaultBranch: 'main', headCommit: await git(remote, 'rev-parse', 'main') },
    });
    expect(await git(remote, 'rev-parse', 'main~1')).toBe(secondCommit);
    expect(await git(remote, 'show', 'main:document.adoc')).toBe('= Three');
    expect(await git(remote, 'show', 'main:notes.adoc')).toBe('not committed');
    expect(await git(cwd, 'for-each-ref', '--format=%(refname)')).toBe(
      [UNDO_REFERENCE, 'refs/heads/main', 'refs/remotes/origin/main'].join('\n'),
    );
    expect(await git(cwd, 'remote', 'get-url', 'origin')).toBe(remoteUrl);
    expect(await git(cwd, 'status', '--porcelain')).toBe('');
  });

  it('publishes under the branch the project is on when none was asked for', async () => {
    const remote = await createTemporaryBareRemote();
    const { cwd, publish } = await connectedBefore(remote);
    await git(cwd, 'symbolic-ref', 'HEAD', 'refs/heads/chapter');
    await git(cwd, 'update-ref', 'refs/heads/chapter', 'main');

    const result = await publish();

    expect(result).toMatchObject({ success: true, value: { defaultBranch: 'chapter' } });
    expect(await git(remote, 'for-each-ref', '--format=%(refname)')).toBe('refs/heads/chapter');
  });

  it('keeps the commits of a branch that went its own way when it is the one published', async () => {
    const remote = await createTemporaryBareRemote();
    const { cwd, publish, secondCommit } = await connectedBefore(remote);
    const ownWork = await git(cwd, '-c', 'user.name=A', '-c', 'user.email=a@example.com', 'commit-tree', 'HEAD~1^{tree}', '-p', 'HEAD~1', '-m', 'own work');
    await git(cwd, 'update-ref', 'refs/heads/chapter', ownWork);

    const result = await publish('chapter');

    expect(result.success).toBe(true);
    expect(await git(remote, 'rev-parse', 'chapter~1')).toBe(ownWork);
    expect(await git(remote, 'show', 'chapter:document.adoc')).toBe('= Three');
    expect(await git(cwd, 'rev-parse', 'main')).toBe(secondCommit);
  });

  it('completes a publish whose worker stopped right after the push', async () => {
    const remote = await createTemporaryBareRemote();
    const { cwd, publish } = await connectedBefore(remote);
    const first = await publish('main');
    await git(cwd, 'update-ref', '-d', 'refs/remotes/origin/main');

    expect(await publish('main')).toEqual(first);
    expect(await git(cwd, 'rev-parse', 'refs/remotes/origin/main')).toBe(await git(remote, 'rev-parse', 'main'));
  });

  it('refuses a remote that holds anything else', async () => {
    const remote = await createTemporaryBareRemote();
    const { cwd, publish } = await connectedBefore(remote);
    await publish('main');
    await git(remote, 'update-ref', 'refs/heads/other', 'main');

    const result = await publish('main');

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.name).toBe('RemoteAlreadyInitializedError');
    await expect(access(path.join(cwd, '.git'))).resolves.toBeUndefined();
  });
});
