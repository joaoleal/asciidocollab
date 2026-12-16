import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { AuthenticationFailedError, GitCommandFailedError, ProjectId } from '@asciidocollab/domain';
import { RealGitCommandRunner } from '../../src/git/git-command-runner.js';
import { type HostAddressResolver } from '../../src/git/egress-allowlist.js';
import {
  commitAll,
  createTemporaryBareRemote,
  createTemporaryStorageRootWithProject,
} from '../helpers/temporary-git-repo.js';
import { startGitHttpServer, type GitHttpServer } from '../helpers/git-http-server.js';
import { withScriptedGit } from '../helpers/scripted-git.js';

const execFile = promisify(execFileCallback);

/** The out-of-band credential the served remote demands (its username is git-worker's fixed one). */
const USERNAME = 'x-access-token';
const TOKEN = 'refresh-fetch-token-DO-NOT-LEAK-71c2';

/** The loopback host the test git-HTTP server binds to; allowlisted so the egress gate admits it. */
const LOOPBACK_HOST = '127.0.0.1';

/** Answers every lookup with a public IP literal so the egress gate admits the loopback test server. */
const resolveToPublicAddress: HostAddressResolver = async () => [{ address: '93.184.216.34' }];

/** Reads the tip commit a ref resolves to in the working tree (test helper, plain `git`). */
async function readReference(cwd: string, reference: string): Promise<string> {
  const result = await execFile('git', ['rev-parse', reference], { cwd });
  return result.stdout.trim();
}

/** Lists the working tree's remote-tracking refs (test helper, plain `git`). */
async function listTrackingReferences(cwd: string): Promise<string[]> {
  const result = await execFile('git', ['for-each-ref', '--format=%(refname)', 'refs/remotes/'], { cwd });
  return result.stdout.split('\n').filter((line) => line.length > 0);
}

/**
 * A project whose `main` is published to a served bare remote (with its tracking ref in place, as an
 * import/initialize leaves it), plus a local `feature` branch carrying two commits that were never
 * pushed — the state "New branch…" followed by edits produces.
 */
async function projectWithUnpublishedBranch(projectIdValue: string): Promise<{
  projectId: ProjectId;
  cwd: string;
  bareRemote: string;
}> {
  const projectId = ProjectId.create(projectIdValue);
  const storageRoot = await createTemporaryStorageRootWithProject(projectId.value);
  const cwd = path.join(storageRoot, projectId.value);

  await writeFile(path.join(cwd, 'document.adoc'), '= Title\n\nFirst.\n');
  await commitAll(cwd, 'initial');
  const bareRemote = await createTemporaryBareRemote();
  await execFile('git', ['push', '-q', bareRemote, 'HEAD:refs/heads/main'], { cwd });
  await execFile('git', ['update-ref', 'refs/remotes/origin/main', 'HEAD'], { cwd });

  await execFile('git', ['checkout', '-q', '-b', 'feature'], { cwd });
  await writeFile(path.join(cwd, 'document.adoc'), '= Title\n\nSecond.\n');
  await commitAll(cwd, 'second');
  await writeFile(path.join(cwd, 'document.adoc'), '= Title\n\nThird.\n');
  await commitAll(cwd, 'third');

  return { projectId, cwd, bareRemote };
}

/** A runner over the storage root holding `cwd`, admitting only the loopback test server. */
function runnerFor(cwd: string): RealGitCommandRunner {
  return new RealGitCommandRunner(path.dirname(cwd), [LOOPBACK_HOST], resolveToPublicAddress);
}

describe('refreshing the remote status of a branch that may not exist on the remote (real git, served remote)', () => {
  let server: GitHttpServer | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  /** Serves `bareRemote` over authenticated smart HTTP and returns the URL to reach it by. */
  async function serve(bareRemote: string): Promise<{ remoteUrl: string }> {
    const started = await startGitHttpServer({
      projectRoot: path.join(bareRemote, '..'),
      requireAuth: { username: USERNAME, password: TOKEN },
    });
    server = started;
    return { remoteUrl: `${started.url}/repo.git` };
  }

  it('succeeds with no remote head for a local branch the remote has never had, creating no tracking ref', async () => {
    const { projectId, cwd, bareRemote } = await projectWithUnpublishedBranch('550e8400-e29b-41d4-a716-446655440701');
    const { remoteUrl } = await serve(bareRemote);
    const runner = runnerFor(cwd);

    const result = await runner.fetchIfPublished(projectId, { remoteUrl, token: TOKEN, username: USERNAME, branch: 'feature' });

    expect(result).toEqual({ success: true, value: { remoteHead: null } });
    expect(await listTrackingReferences(cwd)).toEqual(['refs/remotes/origin/main']);
  });

  it('reports an unpublished branch as not published, ahead by the commits no remote-tracking ref contains', async () => {
    const { projectId, cwd } = await projectWithUnpublishedBranch('550e8400-e29b-41d4-a716-446655440702');
    const runner = runnerFor(cwd);

    const behindAhead = await runner.getBehindAhead(projectId, 'feature');

    expect(behindAhead).toEqual({ success: true, value: { behind: 0, ahead: 2, published: false } });
  });

  it('fetches a published branch exactly as before and reports it as published', async () => {
    const { projectId, cwd, bareRemote } = await projectWithUnpublishedBranch('550e8400-e29b-41d4-a716-446655440703');
    await execFile('git', ['push', '-q', bareRemote, 'feature:refs/heads/feature'], { cwd });
    const pushedTip = await readReference(cwd, 'feature');
    // A further local commit, so the published branch is genuinely ahead of its remote counterpart.
    await writeFile(path.join(cwd, 'document.adoc'), '= Title\n\nFourth.\n');
    await commitAll(cwd, 'fourth');
    const { remoteUrl } = await serve(bareRemote);
    const runner = runnerFor(cwd);

    const result = await runner.fetchIfPublished(projectId, { remoteUrl, token: TOKEN, username: USERNAME, branch: 'feature' });

    expect(result).toEqual({ success: true, value: { remoteHead: pushedTip } });
    expect(await readReference(cwd, 'refs/remotes/origin/feature')).toBe(pushedTip);
    expect(await runner.getBehindAhead(projectId, 'feature')).toEqual({
      success: true,
      value: { behind: 0, ahead: 1, published: true },
    });
  });

  it('drops the stale tracking ref of a branch deleted on the remote, so it reads as unpublished again', async () => {
    const { projectId, cwd, bareRemote } = await projectWithUnpublishedBranch('550e8400-e29b-41d4-a716-446655440704');
    await execFile('git', ['push', '-q', bareRemote, 'feature:refs/heads/feature'], { cwd });
    await execFile('git', ['update-ref', 'refs/remotes/origin/feature', 'feature'], { cwd });
    await execFile('git', ['update-ref', '-d', 'refs/heads/feature'], { cwd: bareRemote });
    const { remoteUrl } = await serve(bareRemote);
    const runner = runnerFor(cwd);

    const result = await runner.fetchIfPublished(projectId, { remoteUrl, token: TOKEN, username: USERNAME, branch: 'feature' });

    expect(result).toEqual({ success: true, value: { remoteHead: null } });
    expect(await listTrackingReferences(cwd)).toEqual(['refs/remotes/origin/main']);
    expect(await runner.getBehindAhead(projectId, 'feature')).toEqual({
      success: true,
      value: { behind: 0, ahead: 2, published: false },
    });
  });

  it('still reports a rejected credential as an authentication failure, never as an unpublished branch', async () => {
    const { projectId, cwd, bareRemote } = await projectWithUnpublishedBranch('550e8400-e29b-41d4-a716-446655440705');
    const { remoteUrl } = await serve(bareRemote);
    const runner = runnerFor(cwd);

    const result = await runner.fetchIfPublished(projectId, { remoteUrl, token: 'wrong-token', username: USERNAME, branch: 'feature' });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toBeInstanceOf(AuthenticationFailedError);
  });

  it('leaves the strict fetch a pull relies on failing for a branch the remote does not have', async () => {
    const { projectId, cwd, bareRemote } = await projectWithUnpublishedBranch('550e8400-e29b-41d4-a716-446655440706');
    const { remoteUrl } = await serve(bareRemote);
    const runner = runnerFor(cwd);

    const result = await runner.fetch(projectId, { remoteUrl, token: TOKEN, username: USERNAME, branch: 'feature' });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toBeInstanceOf(GitCommandFailedError);
  });

  it('reports the original fetch failure when the probe cannot confirm the branch is absent', async () => {
    const { projectId, cwd, bareRemote } = await projectWithUnpublishedBranch('550e8400-e29b-41d4-a716-446655440707');
    const { remoteUrl } = await serve(bareRemote);
    const runner = runnerFor(cwd);

    const result = await withScriptedGit([{ match: 'ls-remote', stderr: 'fatal: early EOF\n', exitCode: 128 }], async () =>
      runner.fetchIfPublished(projectId, { remoteUrl, token: TOKEN, username: USERNAME, branch: 'feature' }),
    );

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toBeInstanceOf(GitCommandFailedError);
  });

  it('reports the original fetch failure when the remote does list the branch after all', async () => {
    const { projectId, cwd, bareRemote } = await projectWithUnpublishedBranch('550e8400-e29b-41d4-a716-446655440708');
    const { remoteUrl } = await serve(bareRemote);
    const runner = runnerFor(cwd);

    // The fetch failed for some other reason while the remote does have the branch: never mistake
    // that for an unpublished branch, and never delete a tracking ref on its account.
    const result = await withScriptedGit(
      [
        // `ls-remote` first: the first matching behavior wins, and it is the more specific match.
        { match: 'ls-remote', stdout: '0123456789abcdef0123456789abcdef01234567\trefs/heads/feature\n' },
        { match: 'fetch', stderr: 'fatal: the remote end hung up unexpectedly\n', exitCode: 128 },
      ],
      async () => runner.fetchIfPublished(projectId, { remoteUrl, token: TOKEN, username: USERNAME, branch: 'feature' }),
    );

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toBeInstanceOf(GitCommandFailedError);
  });

  it('reports a failure when an unpublished branch\'s commit count is not a number', async () => {
    const { projectId, cwd } = await projectWithUnpublishedBranch('550e8400-e29b-41d4-a716-446655440709');
    const runner = runnerFor(cwd);

    const result = await withScriptedGit([{ match: 'rev-list --count --not', stdout: 'not a count\n' }], async () =>
      runner.getBehindAhead(projectId, 'feature'),
    );

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toBeInstanceOf(GitCommandFailedError);
  });

  it('reports a failure, not an unpublished branch, when the local branch does not exist', async () => {
    const { projectId, cwd } = await projectWithUnpublishedBranch('550e8400-e29b-41d4-a716-446655440710');
    const runner = runnerFor(cwd);

    const result = await runner.getBehindAhead(projectId, 'no-such-branch');

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toBeInstanceOf(GitCommandFailedError);
  });
});
