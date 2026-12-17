import { execFile as execFileCallback } from 'node:child_process';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { Claim, runUnderClaim } from '../../src/claim.js';
import { GitProcessError, TRANSFER_TIMEOUT_MS, runGitCommand } from '../../src/git/run-git-command.js';
import { createTestTemporaryDirectory } from '../helpers/temporary-directory.js';

const execFile = promisify(execFileCallback);

/**
 * Puts a `git` first on the path that starts a helper of its own, as git does for every transfer, and
 * waits for it. The helper's process id is written to a file.
 */
async function withSlowGit<T>(seconds: number, run: (shim: { helperId: () => Promise<number>; environment: () => Promise<string> }) => Promise<T>): Promise<T> {
  const directory = await createTestTemporaryDirectory('git-worker-slow-git-');
  const script = `#!/bin/sh\nenv > "${directory}/env"\necho "$@" >> "${directory}/env"\nsleep ${seconds} &\necho $! > "${directory}/pid"\nwait $!\n`;
  await writeFile(path.join(directory, 'git'), script);
  await chmod(path.join(directory, 'git'), 0o755);
  const before = process.env.PATH;
  process.env.PATH = `${directory}:${before ?? ''}`;
  try {
    return await run({
      helperId: async () => Number(await readFile(path.join(directory, 'pid'), 'utf8')),
      environment: () => readFile(path.join(directory, 'env'), 'utf8'),
    });
  } finally {
    process.env.PATH = before;
  }
}

/** Whether a process is still there; one that ended but was not collected yet is not. */
async function isRunning(id: number): Promise<boolean> {
  const { stdout } = await execFile('ps', ['-o', 'stat=', '-p', String(id)]).catch(() => ({ stdout: '' }));
  return stdout.trim().length > 0 && !stdout.startsWith('Z');
}

describe('a git command that takes long', () => {
  it('may take an hour when it transfers a repository, and gives up early only on a connection that stalls', async () => {
    const cwd = await createTestTemporaryDirectory('git-worker-cwd-');
    await withSlowGit(0, async ({ environment }) => {
      await runGitCommand(cwd, { command: 'fetch', transfer: true });
      expect(await environment()).toContain('http.lowSpeedTime=90');
    });
    expect(TRANSFER_TIMEOUT_MS).toBe(60 * 60_000);
  });

  it('never takes a lock that only a read would want, so that it can not get in the way of an operation', async () => {
    const cwd = await createTestTemporaryDirectory('git-worker-cwd-');
    await withSlowGit(0, async ({ environment }) => {
      await runGitCommand(cwd, { command: 'status' });
      expect(await environment()).toContain('GIT_OPTIONAL_LOCKS=0\n');
    });
  });

  it('is ended together with the helpers it started', async () => {
    const cwd = await createTestTemporaryDirectory('git-worker-cwd-');
    await withSlowGit(60, async ({ helperId }) => {
      const failure = await runGitCommand(cwd, { command: 'fetch', transfer: true, timeoutMs: 500 }).catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(GitProcessError);
      expect(failure).toMatchObject({ networkFailureKind: 'unreachable' });
      await sleep(100);
      expect(await isRunning(await helperId())).toBe(false);
    });
  });

  it('is ended when another worker has taken the operation over', async () => {
    const cwd = await createTestTemporaryDirectory('git-worker-cwd-');
    await withSlowGit(60, async ({ helperId }) => {
      const claim = new Claim(async () => false, { confirmedForMs: 60_000 });
      const transfer = runUnderClaim(claim, () => runGitCommand(cwd, { command: 'fetch', transfer: true })).catch((error: unknown) => error);
      await sleep(500);
      await claim.refresh();

      expect(await transfer).toBeInstanceOf(Error);
      expect(await isRunning(await helperId())).toBe(false);
    });
  });
});
