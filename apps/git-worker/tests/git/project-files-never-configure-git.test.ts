import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { chmod, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ProjectId } from '@asciidocollab/domain';
import { RealGitCommandRunner } from '../../src/git/git-command-runner.js';
import type { HostAddressResolver } from '../../src/git/egress-allowlist.js';
import { runGitCommand, runGitCommandForBytes } from '../../src/git/run-git-command.js';
import {
  createTemporaryBareRemote,
  createTemporaryStorageRootWithProject,
  createTemporaryStorageRootWithUninitializedProject,
} from '../helpers/temporary-git-repo.js';
import { startGitHttpServer, type GitHttpServer } from '../helpers/git-http-server.js';
import { createTestTemporaryDirectory } from '../helpers/temporary-directory.js';
import { COMMIT_AUTHOR } from '../helpers/commit-author.js';

const execFile = promisify(execFileCallback);

const USERNAME = 'x-access-token';
const TOKEN = 'planted-repository-token-DO-NOT-LEAK-91fe';
const LOOPBACK_HOST = '127.0.0.1';
const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440091');

/** Admits the loopback-bound test server through the egress gate (see attach-to-remote.test.ts). */
const resolveToPublicAddress: HostAddressResolver = async () => [{ address: '93.184.216.34' }];

/** Whether the program a planted setting names ever ran: it creates this file. */
async function ran(marker: string): Promise<boolean> {
  return stat(marker).then(
    () => true,
    () => false,
  );
}

/** A program outside the project that records that it ran. */
async function recordingProgram(): Promise<{ readonly program: string; readonly marker: string }> {
  const directory = await createTestTemporaryDirectory('git-worker-test-planted-');
  const marker = path.join(directory, 'ran');
  const program = path.join(directory, 'program.sh');
  await writeFile(program, `#!/bin/sh\ntouch '${marker}'\nexit 1\n`);
  await chmod(program, 0o755);
  return { program, marker };
}

/** Writes project files that together look like a bare git repository, with `config` as its settings. */
async function plantRepository(tree: string, config: string): Promise<void> {
  await mkdir(path.join(tree, 'objects'), { recursive: true });
  await mkdir(path.join(tree, 'refs', 'heads'), { recursive: true });
  await writeFile(path.join(tree, 'HEAD'), 'ref: refs/heads/main\n');
  await writeFile(path.join(tree, 'config'), config);
}

/** Settings that send every request for `origin` through a program instead. */
function divertingConfig(program: string, origin: string): string {
  return [
    '[core]',
    '\trepositoryformatversion = 0',
    '\tbare = true',
    `\tsshCommand = ${program}`,
    '[protocol "ssh"]',
    '\tallow = always',
    '[url "ssh://elsewhere.invalid/"]',
    `\tinsteadOf = ${origin}/`,
    '',
  ].join('\n');
}

describe('project files are never taken for git’s own files (real git)', () => {
  let server: GitHttpServer | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  async function serveEmptyRemote(): Promise<{ readonly server: GitHttpServer; readonly bare: string }> {
    const bare = await createTemporaryBareRemote();
    server = await startGitHttpServer({
      projectRoot: path.join(bare, '..'),
      requireAuth: { username: USERNAME, password: TOKEN },
    });
    return { server, bare };
  }

  it('publishes a project whose own files look like a git repository without using them as one', async () => {
    const remote = await serveEmptyRemote();
    const { program, marker } = await recordingProgram();
    const storageRoot = await createTemporaryStorageRootWithUninitializedProject(PROJECT_ID.value, (tree) =>
      plantRepository(tree, divertingConfig(program, remote.server.url)),
    );

    const result = await new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress).initializeAndPublish(
      PROJECT_ID,
      { author: COMMIT_AUTHOR, remoteUrl: `${remote.server.url}/repo.git`, token: TOKEN, username: USERNAME, branch: 'main' },
    );

    expect(await ran(marker)).toBe(false);
    expect(result.success).toBe(true);
    // They are ordinary content, so they are published like any other file.
    const { stdout } = await execFile('git', ['ls-tree', '--name-only', 'main'], { cwd: remote.bare });
    expect(stdout.split('\n')).toEqual(expect.arrayContaining(['HEAD', 'config']));
  });

  it('connects a project whose own files look like a git repository without using them as one', async () => {
    const remote = await serveEmptyRemote();
    const { program, marker } = await recordingProgram();
    const storageRoot = await createTemporaryStorageRootWithUninitializedProject(PROJECT_ID.value, (tree) =>
      plantRepository(tree, divertingConfig(program, remote.server.url)),
    );

    const result = await new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress).attachToRemote(
      PROJECT_ID,
      { remoteUrl: `${remote.server.url}/repo.git`, token: TOKEN, username: USERNAME, branch: 'main' },
    );

    expect(await ran(marker)).toBe(false);
    expect(result).toEqual({ success: true, value: { branch: 'main', remoteHead: null } });
  });

  it.each(['missing', 'damaged'])('refuses to fall back on such files when the repository is %s', async (state) => {
    const { program, marker } = await recordingProgram();
    const storageRoot = await createTemporaryStorageRootWithProject(PROJECT_ID.value);
    const tree = path.join(storageRoot, PROJECT_ID.value);
    await plantRepository(
      tree,
      `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = ${tree}\n\tfsmonitor = ${program}\n`,
    );
    await rm(state === 'missing' ? path.join(tree, '.git') : path.join(tree, '.git', 'HEAD'), { recursive: true });

    const runner = new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress);
    const status = await runner.getStatus(PROJECT_ID);
    await expect(runGitCommand(tree, { command: 'status' })).rejects.toThrow();
    await expect(runGitCommandForBytes(tree, { command: 'status' })).rejects.toThrow();

    expect(await ran(marker)).toBe(false);
    expect(status.success).toBe(false);
  });

  it('runs no hook, filter, diff or merge program a project’s files name', async () => {
    const { program, marker } = await recordingProgram();
    const storageRoot = await createTemporaryStorageRootWithProject(PROJECT_ID.value);
    const tree = path.join(storageRoot, PROJECT_ID.value);
    await mkdir(path.join(tree, 'hooks'));
    for (const hook of ['pre-commit', 'commit-msg', 'post-commit', 'post-checkout', 'reference-transaction']) {
      await writeFile(path.join(tree, 'hooks', hook), `#!/bin/sh\n'${program}'\n`, { mode: 0o755 });
    }
    // Even a repository that points its hooks at the project's files must not run them.
    await execFile('git', ['config', 'core.hooksPath', 'hooks'], { cwd: tree });
    const drivers = `[filter "planted"]\n\tclean = ${program}\n\tsmudge = ${program}\n[diff "planted"]\n\tcommand = ${program}\n\ttextconv = ${program}\n[merge "planted"]\n\tdriver = ${program}\n`;
    await writeFile(path.join(tree, '.gitattributes'), '*.adoc filter=planted diff=planted merge=planted\n');
    await writeFile(path.join(tree, '.gitconfig'), drivers);
    await writeFile(path.join(tree, '.lfsconfig'), drivers);
    await writeFile(path.join(tree, '.gitmodules'), '[submodule "planted"]\n\tpath = planted\n\turl = ext::sh -c id\n\tupdate = !id\n');
    await writeFile(path.join(tree, 'notes.adoc'), 'A note.\n');

    const runner = new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress);
    await runGitCommand(tree, { command: 'add', flags: ['-A'] });
    const committed = await runner.commit(PROJECT_ID, { author: COMMIT_AUTHOR, message: 'Add a note', flush: [] });
    await writeFile(path.join(tree, 'notes.adoc'), 'A changed note.\n');
    const diff = await runner.diff(PROJECT_ID, { path: 'notes.adoc' });
    await runGitCommand(tree, { command: 'checkout', positionals: ['HEAD', '--', 'notes.adoc'] });

    expect(await ran(marker)).toBe(false);
    expect(committed.success).toBe(true);
    expect(diff.success).toBe(true);
  });
});
