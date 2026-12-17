import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { BranchExistsOnRemoteError, NonFastForwardError, ProjectId } from '@asciidocollab/domain';
import { RealGitCommandRunner } from '../../src/git/git-command-runner.js';
import { type HostAddressResolver } from '../../src/git/egress-allowlist.js';
import {
  commitAll,
  createTemporaryBareRemote,
  createTemporaryStorageRootWithProject,
} from '../helpers/temporary-git-repo.js';
import { startGitHttpServer, type GitHttpServer } from '../helpers/git-http-server.js';

const execFile = promisify(execFileCallback);

const USERNAME = 'x-access-token';
const TOKEN = 'branch-taken-token-DO-NOT-LEAK-71c2';
const LOOPBACK_HOST = '127.0.0.1';

/** Answers every lookup with a public address, so the egress gate admits the loopback test server. */
const resolveToPublicAddress: HostAddressResolver = async () => [{ address: '93.184.216.34' }];

/**
 * A project on `main` published to a bare remote, where someone else then pushed a `feature` branch
 * of their own. The project has not fetched since, so it knows nothing of that branch.
 */
async function projectWithAnUnfetchedRemoteBranch(projectId: ProjectId): Promise<{
  storageRoot: string;
  cwd: string;
  bareRemote: string;
}> {
  const storageRoot = await createTemporaryStorageRootWithProject(projectId.value);
  const cwd = path.join(storageRoot, projectId.value);
  await writeFile(path.join(cwd, 'document.adoc'), '= Title\n');
  await commitAll(cwd, 'initial');
  const bareRemote = await createTemporaryBareRemote();
  await execFile('git', ['push', '-q', bareRemote, 'HEAD:refs/heads/main'], { cwd });

  const elsewhere = `${bareRemote}-elsewhere`;
  await execFile('git', ['clone', '-q', bareRemote, elsewhere]);
  await execFile('git', ['checkout', '-q', '-b', 'feature'], { cwd: elsewhere });
  await writeFile(path.join(elsewhere, 'theirs.adoc'), 'theirs\n');
  await execFile('git', ['add', '.'], { cwd: elsewhere });
  await execFile('git', ['-c', 'user.name=Other', '-c', 'user.email=other@example.com', 'commit', '-q', '-m', 'theirs'], { cwd: elsewhere });
  await execFile('git', ['push', '-q', 'origin', 'feature'], { cwd: elsewhere });
  return { storageRoot, cwd, bareRemote };
}

describe('a branch name the remote has taken, before any fetch brought it in', () => {
  let server: GitHttpServer | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  it('is refused at creation when the caller has just asked the remote', async () => {
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440071');
    const { storageRoot } = await projectWithAnUnfetchedRemoteBranch(projectId);
    const runner = new RealGitCommandRunner(storageRoot);

    const refused = await runner.createBranch(projectId, { name: 'feature', remoteBranches: ['main', 'feature'] });
    expect(refused.success).toBe(false);
    expect(refused.success ? null : refused.error).toBeInstanceOf(BranchExistsOnRemoteError);

    const allowed = await runner.createBranch(projectId, { name: 'mine', remoteBranches: ['main', 'feature'] });
    expect(allowed).toEqual({ success: true, value: { name: 'mine' } });
  });

  it('is listed by the remote listing the creation asks', async () => {
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440072');
    const { storageRoot, bareRemote } = await projectWithAnUnfetchedRemoteBranch(projectId);
    server = await startGitHttpServer({
      projectRoot: path.join(bareRemote, '..'),
      requireAuth: { username: USERNAME, password: TOKEN },
    });
    const runner = new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress);

    const listing = await runner.listRemoteBranches({
      remoteUrl: `${server.url}/${path.basename(bareRemote)}`,
      token: TOKEN,
      username: USERNAME,
    });

    expect(listing.success && listing.value.branches).toEqual(['feature', 'main']);
  });

  it('is refused at push as a taken name, not as commits to pull, when the creation could not ask', async () => {
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440073');
    const { storageRoot, cwd, bareRemote } = await projectWithAnUnfetchedRemoteBranch(projectId);
    const runner = new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress);
    expect(await runner.createBranch(projectId, { name: 'feature' })).toEqual({ success: true, value: { name: 'feature' } });
    await execFile('git', ['checkout', '-q', 'feature'], { cwd });
    await writeFile(path.join(cwd, 'mine.adoc'), 'mine\n');
    await commitAll(cwd, 'mine');
    server = await startGitHttpServer({
      projectRoot: path.join(bareRemote, '..'),
      requireAuth: { username: USERNAME, password: TOKEN },
    });
    const remoteUrl = `${server.url}/${path.basename(bareRemote)}`;

    const taken = await runner.push(projectId, { remoteUrl, token: TOKEN, username: USERNAME, branch: 'feature' });
    expect(taken.success ? null : taken.error).toBeInstanceOf(BranchExistsOnRemoteError);

    // Once a fetch has brought the remote's branch in, the same refusal is ordinary divergence.
    await execFile('git', ['fetch', '-q', bareRemote, 'refs/heads/feature:refs/remotes/origin/feature'], { cwd });
    const diverged = await runner.push(projectId, { remoteUrl, token: TOKEN, username: USERNAME, branch: 'feature' });
    expect(diverged.success ? null : diverged.error).toBeInstanceOf(NonFastForwardError);
  });
});
