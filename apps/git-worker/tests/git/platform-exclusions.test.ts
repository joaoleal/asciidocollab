import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ProjectId } from '@asciidocollab/domain';
import { RealGitCommandRunner } from '../../src/git/git-command-runner.js';
import { type HostAddressResolver } from '../../src/git/egress-allowlist.js';
import { stageAllProjectContent } from '../../src/git/working-tree.js';
import { runGitCommand } from '../../src/git/run-git-command.js';
import {
  commitAll,
  createTemporaryBareRemote,
  createTemporaryStorageRootWithProject,
  createTemporaryStorageRootWithUninitializedProject,
} from '../helpers/temporary-git-repo.js';
import { startGitHttpServer, type GitHttpServer } from '../helpers/git-http-server.js';
import { COMMIT_AUTHOR } from '../helpers/commit-author.js';

const execFile = promisify(execFileCallback);

const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440731');
const USERNAME = 'x-access-token';
const TOKEN = 'platform-exclusions-token-DO-NOT-LEAK';
const LOOPBACK_HOST = '127.0.0.1';
const resolveToPublicAddress: HostAddressResolver = async () => [{ address: '93.184.216.34' }];

/** The `.gitignore` a user may have written, or none at all (null). */
const USER_GITIGNORES: ReadonlyArray<readonly [string, string | null]> = [
  ['there is no .gitignore', null],
  ['the .gitignore is empty', ''],
  ['the .gitignore re-includes the platform files', '!.collab/\n!.collab/**\n!*.tmp\n'],
  ['the .gitignore re-includes everything', '!*\n'],
];

/** Runs plain `git` for setup and inspection, not the wrapper under test. */
async function git(cwd: string, arguments_: string[]): Promise<string> {
  const result = await execFile('git', arguments_, { cwd });
  return result.stdout;
}

/** Writes the platform's own files into a working tree: collaboration state, files set aside for a deletion, a file store temp file and a replacement's backup. */
async function writePlatformFiles(cwd: string): Promise<void> {
  await mkdir(path.join(cwd, '.collab'), { recursive: true });
  await writeFile(path.join(cwd, '.collab', 'yjs-state.bin'), 'yjs-blob');
  const setAside = path.join(cwd, '.collab', 'deleted', '550e8400-e29b-41d4-a716-446655440098.550e8400-e29b-41d4-a716-446655440099');
  await mkdir(setAside, { recursive: true });
  await writeFile(path.join(setAside, 'chapter.adoc'), 'a file being deleted');
  await mkdir(path.join(cwd, 'chapters', '.collab'), { recursive: true });
  await writeFile(path.join(cwd, 'chapters', '.collab', 'nested.bin'), 'nested');
  await writeFile(path.join(cwd, 'guide.adoc.tmp'), 'partial atomic write');
  await writeFile(path.join(cwd, 'cover.png.550e8400-e29b-41d4-a716-446655440099.old.tmp'), 'old bytes a replacement kept');
}

/** Whether `relative` names a platform file. */
function isPlatformPath(relative: string): boolean {
  return relative.split('/').includes('.collab') || relative.endsWith('.tmp');
}

/** A committed project whose user `.gitignore` is `gitignore` (or absent), with the platform's files beside it. */
async function project(gitignore: string | null): Promise<{ cwd: string; runner: RealGitCommandRunner }> {
  const storageRoot = await createTemporaryStorageRootWithProject(PROJECT_ID.value);
  const cwd = path.join(storageRoot, PROJECT_ID.value);
  await git(cwd, ['config', 'commit.gpgsign', 'false']);
  await writeFile(path.join(cwd, 'guide.adoc'), 'guide\n');
  await commitAll(cwd, 'initial');
  if (gitignore !== null) await writeFile(path.join(cwd, '.gitignore'), gitignore);
  await writePlatformFiles(cwd);
  await writeFile(path.join(cwd, 'notes.adoc'), 'notes\n');
  return { cwd, runner: new RealGitCommandRunner(storageRoot, []) };
}

describe('the platform’s own files, whatever the user’s .gitignore says', () => {
  it.each(USER_GITIGNORES)('are never listed as changes or as ignored when %s', async (_case, gitignore) => {
    const { runner } = await project(gitignore);

    const status = await runner.getStatus(PROJECT_ID, { includeIgnored: true });

    expect(status.success).toBe(true);
    if (!status.success) return;
    const changed = status.value.changes.map((change) => change.path);
    expect(changed).toContain('notes.adoc');
    expect(changed.filter(isPlatformPath)).toEqual([]);
    expect((status.value.ignored?.paths ?? []).filter(isPlatformPath)).toEqual([]);
  });

  it.each(USER_GITIGNORES)('are never staged with the rest of the project when %s', async (_case, gitignore) => {
    const { cwd } = await project(gitignore);

    await stageAllProjectContent(cwd);

    const stagedList = await git(cwd, ['diff', '--cached', '--name-only']);
    const staged = stagedList.split('\n').filter((line) => line.length > 0);
    expect(staged).toContain('notes.adoc');
    expect(staged.filter(isPlatformPath)).toEqual([]);
  });

  it('are ignored by git itself without any .gitignore, through the repository’s own info/exclude', async () => {
    const { cwd } = await project(null);

    const { stdout } = await runGitCommand(cwd, {
      command: 'check-ignore',
      positionals: ['.collab/yjs-state.bin', 'chapters/.collab/nested.bin', 'guide.adoc.tmp'],
    });

    expect(stdout.split('\n').filter((line) => line.length > 0)).toEqual([
      '.collab/yjs-state.bin',
      'chapters/.collab/nested.bin',
      'guide.adoc.tmp',
    ]);
  });

  it('are put back in info/exclude before the next command when the file was changed or removed', async () => {
    const { cwd } = await project(null);
    const excludeFile = path.join(cwd, '.git', 'info', 'exclude');
    await writeFile(excludeFile, '# nothing here\n');

    const first = await runGitCommand(cwd, { command: 'check-ignore', positionals: ['.collab/yjs-state.bin'] });
    await rm(excludeFile);
    const second = await runGitCommand(cwd, { command: 'check-ignore', positionals: ['guide.adoc.tmp'] });

    expect(first.stdout.trim()).toBe('.collab/yjs-state.bin');
    expect(second.stdout.trim()).toBe('guide.adoc.tmp');
    expect(await readFile(excludeFile, 'utf8')).toContain('.collab/');
  });
});

describe('the user’s .gitignore', () => {
  it('is left exactly as the user wrote it by a status read', async () => {
    const written = '# mine\n!.collab/\nbuild/\n';
    const { cwd, runner } = await project(written);

    await runner.getStatus(PROJECT_ID, { includeIgnored: true });

    expect(await readFile(path.join(cwd, '.gitignore'), 'utf8')).toBe(written);
  });

  it('is not created by a status read when the project has none', async () => {
    const { cwd, runner } = await project(null);

    await runner.getStatus(PROJECT_ID);

    await expect(access(path.join(cwd, '.gitignore'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('decides what else is ignored, read afresh each time it is edited', async () => {
    const { cwd, runner } = await project('');
    await writeFile(path.join(cwd, 'draft.adoc'), 'draft\n');

    const before = await runner.getStatus(PROJECT_ID, { includeIgnored: true });
    await writeFile(path.join(cwd, '.gitignore'), 'draft.adoc\n');
    const after = await runner.getStatus(PROJECT_ID, { includeIgnored: true });

    expect(before.success && before.value.changes.map((change) => change.path)).toContain('draft.adoc');
    expect(after.success && after.value.changes.map((change) => change.path)).not.toContain('draft.adoc');
    expect(after.success && after.value.ignored?.paths).toContain('draft.adoc');
  });
});

describe('initializing and publishing a project', () => {
  let server: GitHttpServer | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  it.each(USER_GITIGNORES)(
    'publishes neither the platform’s files nor a .gitignore of its own when %s',
    async (_case, gitignore) => {
      const storageRoot = await createTemporaryStorageRootWithUninitializedProject(PROJECT_ID.value, async (tree) => {
        await writeFile(path.join(tree, 'guide.adoc'), '= Guide\n');
        if (gitignore !== null) await writeFile(path.join(tree, '.gitignore'), gitignore);
        await writePlatformFiles(tree);
      });
      const cwd = path.join(storageRoot, PROJECT_ID.value);
      const bareRemote = await createTemporaryBareRemote();
      server = await startGitHttpServer({
        projectRoot: path.join(bareRemote, '..'),
        requireAuth: { username: USERNAME, password: TOKEN },
      });

      const result = await new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress).initializeAndPublish(
        PROJECT_ID,
        { author: COMMIT_AUTHOR, remoteUrl: `${server.url}/repo.git`, token: TOKEN, username: USERNAME, branch: 'main' },
      );

      expect(result.success).toBe(true);
      const tree = await git(bareRemote, ['ls-tree', '-r', '--name-only', 'main']);
      const published = tree.split('\n').filter(Boolean);
      expect(published.filter(isPlatformPath)).toEqual([]);
      expect(published).toEqual(gitignore === null ? ['guide.adoc'] : ['.gitignore', 'guide.adoc']);
      if (gitignore === null) {
        await expect(access(path.join(cwd, '.gitignore'))).rejects.toMatchObject({ code: 'ENOENT' });
      } else {
        expect(await readFile(path.join(cwd, '.gitignore'), 'utf8')).toBe(gitignore);
      }
    },
  );
});
