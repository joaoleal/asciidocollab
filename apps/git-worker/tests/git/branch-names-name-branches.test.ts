import { execFile as execFileCallback } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { BranchExistsOnRemoteError, GitOperationId, ProjectId, RemoteHostNotAllowedError } from '@asciidocollab/domain';
import { RealGitCommandRunner } from '../../src/git/git-command-runner.js';
import { startGitHttpServer } from '../helpers/git-http-server.js';
import { createPushedRepoPair, createTemporaryStorageRootWithProject } from '../helpers/temporary-git-repo.js';
import { withArgvCapturingGit } from '../helpers/argv-capturing-git.js';

const execFile = promisify(execFileCallback);
const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440078');

async function git(cwd: string, ...arguments_: string[]): Promise<string> {
  const { stdout } = await execFile('git', arguments_, { cwd });
  return stdout.trim();
}

async function projectWithCommit(): Promise<{ storageRoot: string; cwd: string }> {
  const storageRoot = await createTemporaryStorageRootWithProject(PROJECT_ID.value);
  const cwd = path.join(storageRoot, PROJECT_ID.value);
  await writeFile(path.join(cwd, 'index.adoc'), '= Committed\n');
  await git(cwd, 'add', '-A');
  await git(cwd, 'commit', '-q', '-m', 'base');
  return { storageRoot, cwd };
}

function switchTo(storageRoot: string, branch: string) {
  return new RealGitCommandRunner(storageRoot, []).checkout(PROJECT_ID, {
    branch,
    flush: [],
    stashLocal: false,
    operationId: GitOperationId.create(randomUUID()),
  });
}

describe('a branch name given to git names a branch and nothing else', () => {
  it('a switch to the name of a file is refused, and the file’s uncommitted changes stay', async () => {
    const { storageRoot, cwd } = await projectWithCommit();
    await writeFile(path.join(cwd, 'index.adoc'), '= Not committed yet\n');

    const switched = await switchTo(storageRoot, 'index.adoc');

    expect(switched.success).toBe(false);
    expect(await readFile(path.join(cwd, 'index.adoc'), 'utf8')).toBe('= Not committed yet\n');
  });

  it.each(['v1.0', 'refs/heads/main'])('a switch to %p, which is no branch name here, leaves the project on its branch', async (name) => {
    const { storageRoot, cwd } = await projectWithCommit();
    await git(cwd, 'branch', '-M', 'main');
    await git(cwd, 'tag', 'v1.0');

    const switched = await switchTo(storageRoot, name);

    expect(switched.success).toBe(false);
    expect(await git(cwd, 'symbolic-ref', 'HEAD')).toBe('refs/heads/main');
  });

  it.each([
    ['a tag', async (cwd: string) => git(cwd, 'tag', 'release', 'HEAD').then(() => 'release')],
    ['the short hash of a commit', async (cwd: string) => git(cwd, 'rev-parse', '--short=8', 'HEAD')],
  ])('a switch to a branch of the remote that shares its name with %s lands on that branch', async (_what, nameTwice) => {
    const { storageRoot, cwd } = await projectWithCommit();
    await git(cwd, 'branch', '-M', 'main');
    const name = await nameTwice(cwd);
    await git(cwd, 'checkout', '-q', '-b', 'elsewhere');
    await writeFile(path.join(cwd, 'release.adoc'), '= Only there\n');
    await git(cwd, 'add', '-A');
    await git(cwd, 'commit', '-q', '-m', 'release');
    const tip = await git(cwd, 'rev-parse', 'HEAD');
    await git(cwd, 'update-ref', `refs/remotes/origin/${name}`, 'HEAD');
    await git(cwd, 'checkout', '-q', 'main');
    await git(cwd, 'branch', '-q', '-D', 'elsewhere');

    const switched = await switchTo(storageRoot, name);

    expect(switched.success).toBe(true);
    expect(await git(cwd, 'symbolic-ref', 'HEAD')).toBe(`refs/heads/${name}`);
    expect(await git(cwd, 'rev-parse', 'HEAD')).toBe(tip);
    const listed = await new RealGitCommandRunner(storageRoot, []).listBranches(PROJECT_ID);
    expect(listed).toEqual({
      success: true,
      value: { current: name, branches: ['main', name].toSorted(), remoteBranches: [] },
    });
  });

  it('a new branch is refused the name of a branch that only the remote has', async () => {
    const { storageRoot, cwd } = await projectWithCommit();
    await git(cwd, 'update-ref', 'refs/remotes/origin/develop', 'HEAD');
    const runner = new RealGitCommandRunner(storageRoot, []);

    const created = await runner.createBranch(PROJECT_ID, { name: 'develop' });

    expect(created.success ? null : created.error).toBeInstanceOf(BranchExistsOnRemoteError);
    expect(await git(cwd, 'branch', '--list', 'develop')).toBe('');
  });

  it('a push of a branch whose name starts with a plus never overwrites the branch named after it', async () => {
    const { remoteProjectRoot, remotePath } = await createPushedRepoPair();
    const remoteTip = await git(remotePath, 'rev-parse', 'refs/heads/main');
    const { storageRoot, cwd } = await projectWithCommit();
    await git(cwd, 'branch', '-M', 'main');
    await git(cwd, 'checkout', '-q', '-b', '+main');
    const server = await startGitHttpServer({ projectRoot: remoteProjectRoot });

    try {
      await git(remotePath, 'config', 'http.receivepack', 'true');
      const runner = new RealGitCommandRunner(storageRoot, ['127.0.0.1'], async () => [{ address: '93.184.216.34' }]);
      const remote = { remoteUrl: `${server.url}/repo.git`, token: 'unused', username: 'x-access-token' };

      const pushed = await runner.push(PROJECT_ID, { ...remote, branch: '+main' });
      const pushedMain = await runner.push(PROJECT_ID, { ...remote, branch: 'main' });

      expect(pushed.success).toBe(true);
      expect(await git(remotePath, 'rev-parse', 'refs/heads/main')).toBe(remoteTip);
      expect(await git(remotePath, 'rev-parse', 'refs/heads/+main')).toBe(await git(cwd, 'rev-parse', 'HEAD'));
      // No fetch ever brought the remote's main in, so the refusal names the taken branch name.
      expect(pushedMain.success ? null : pushedMain.error).toBeInstanceOf(BranchExistsOnRemoteError);
    } finally {
      await server.close();
    }
  });
});

describe('a remote stored with a plain HTTP address', () => {
  it('is refused before git runs, so its token is never sent', async () => {
    const { storageRoot } = await projectWithCommit();
    const runner = new RealGitCommandRunner(storageRoot, ['git.example.com'], async () => [{ address: '93.184.216.34' }]);

    const { fetched, calls } = await withArgvCapturingGit(async (getCalls) => {
      const result = await runner.fetch(PROJECT_ID, {
        remoteUrl: 'http://git.example.com/acme/handbook.git',
        token: 'unused',
        username: 'x-access-token',
        branch: 'main',
      });
      return { fetched: result, calls: await getCalls() };
    });

    expect(fetched.success ? null : fetched.error).toBeInstanceOf(RemoteHostNotAllowedError);
    expect(calls).toEqual([]);
  });
});
