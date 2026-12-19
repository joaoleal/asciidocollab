import { access, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  adoptBranchForPublishing,
  commitProjectFiles,
  isAlreadyPublished,
  readCommit,
  rememberRepositoryState,
} from '../../src/git/publishable-history.js';
import { runGitCommand } from '../../src/git/run-git-command.js';
import { COMMIT_AUTHOR } from '../helpers/commit-author.js';
import { createTemporaryWorkingTree } from '../helpers/temporary-git-repo.js';

/** Every path the commit at `HEAD` holds. */
async function committedPaths(cwd: string): Promise<string[]> {
  const { stdout } = await runGitCommand(cwd, { command: 'ls-tree', flags: ['-r', '--name-only'], positionals: ['HEAD'] });
  return stdout.split('\n').filter((line) => line.length > 0);
}

describe('commitProjectFiles, on its own', () => {
  it.each([
    ['there is no .gitignore at all', null],
    ['the .gitignore re-includes them and holds none of the platform rules', '!.collab/\n!*.tmp\n'],
  ])('never commits the collaboration state or a temporary file when %s', async (_case, gitignore) => {
    const cwd = await createTemporaryWorkingTree();
    if (gitignore !== null) await writeFile(path.join(cwd, '.gitignore'), gitignore);
    await writeFile(path.join(cwd, 'document.adoc'), '= Title\n');
    await mkdir(path.join(cwd, '.collab'), { recursive: true });
    await writeFile(path.join(cwd, '.collab', 'yjs-state.bin'), 'yjs-blob');
    await writeFile(path.join(cwd, 'document.adoc.tmp'), 'partial atomic write');

    await commitProjectFiles(cwd, COMMIT_AUTHOR);

    const committed = await committedPaths(cwd);
    expect(committed).toContain('document.adoc');
    expect(committed.filter((entry) => entry.startsWith('.collab/') || entry.endsWith('.tmp'))).toEqual([]);
  });
});

/** Reads what `HEAD` names: a branch reference, or null when it is detached. */
async function headReference(cwd: string): Promise<string | null> {
  return runGitCommand(cwd, { command: 'symbolic-ref', flags: ['-q', 'HEAD'] })
    .then((output) => output.stdout.trim())
    .catch(() => null);
}

/** A working tree with one commit on `main` holding `document.adoc`. */
async function treeWithOneCommit(): Promise<{ cwd: string; first: string }> {
  const cwd = await createTemporaryWorkingTree();
  await writeFile(path.join(cwd, 'document.adoc'), '= Title\n');
  await commitProjectFiles(cwd, COMMIT_AUTHOR);
  const first = await readCommit(cwd, 'HEAD');
  if (first === null) throw new Error('the first commit was not made');
  return { cwd, first };
}

describe('commitProjectFiles, with nothing new', () => {
  it('makes no commit when the branch already holds every file as it is', async () => {
    const { cwd, first } = await treeWithOneCommit();

    await commitProjectFiles(cwd, COMMIT_AUTHOR);

    expect(await readCommit(cwd, 'HEAD')).toBe(first);
  });
});

describe('rememberRepositoryState', () => {
  it('takes back a branch the publish created, and puts a detached HEAD back on its commit', async () => {
    const { cwd, first } = await treeWithOneCommit();
    await runGitCommand(cwd, { command: 'update-ref', flags: ['--no-deref'], positionals: ['HEAD', first] });
    const state = await rememberRepositoryState(cwd, 'publish');

    await adoptBranchForPublishing(cwd, 'publish');
    await writeFile(path.join(cwd, 'more.adoc'), 'more\n');
    await commitProjectFiles(cwd, COMMIT_AUTHOR);
    await state.restore();
    await state.release();

    expect(await readCommit(cwd, 'refs/heads/publish')).toBeNull();
    expect(await headReference(cwd)).toBeNull();
    expect(await readCommit(cwd, 'HEAD')).toBe(first);
  });

  it('puts a branch that existed back on its commit, and removes an index there was none of before', async () => {
    const { cwd, first } = await treeWithOneCommit();
    await rm(path.join(cwd, '.git', 'index'));
    const state = await rememberRepositoryState(cwd, 'main');

    await writeFile(path.join(cwd, 'more.adoc'), 'more\n');
    await commitProjectFiles(cwd, COMMIT_AUTHOR);
    await state.restore();
    await state.release();

    expect(await readCommit(cwd, 'refs/heads/main')).toBe(first);
    expect(await headReference(cwd)).toBe('refs/heads/main');
    await expect(access(path.join(cwd, '.git', 'index'))).rejects.toThrow(/ENOENT/);
  });
});

describe('adoptBranchForPublishing', () => {
  it('leaves a project that is on the branch already as it is', async () => {
    const { cwd, first } = await treeWithOneCommit();

    await adoptBranchForPublishing(cwd, 'main');

    expect(await headReference(cwd)).toBe('refs/heads/main');
    expect(await readCommit(cwd, 'HEAD')).toBe(first);
  });

  it('moves a branch whose history the present one contains up to the present commit', async () => {
    const { cwd, first } = await treeWithOneCommit();
    await runGitCommand(cwd, { command: 'update-ref', positionals: ['refs/heads/publish', first] });
    await writeFile(path.join(cwd, 'more.adoc'), 'more\n');
    await commitProjectFiles(cwd, COMMIT_AUTHOR);
    const second = await readCommit(cwd, 'HEAD');

    await adoptBranchForPublishing(cwd, 'publish');

    expect(await headReference(cwd)).toBe('refs/heads/publish');
    expect(await readCommit(cwd, 'refs/heads/publish')).toBe(second);
  });

  it('keeps the commits of a branch that has some of its own', async () => {
    const { cwd, first } = await treeWithOneCommit();
    await runGitCommand(cwd, { command: 'checkout', flags: ['-q', '-b', 'publish'] });
    await writeFile(path.join(cwd, 'theirs.adoc'), 'theirs\n');
    await commitProjectFiles(cwd, COMMIT_AUTHOR);
    const own = await readCommit(cwd, 'HEAD');
    await runGitCommand(cwd, { command: 'checkout', flags: ['-q', 'main'] });

    await adoptBranchForPublishing(cwd, 'publish');

    expect(await headReference(cwd)).toBe('refs/heads/publish');
    expect(await readCommit(cwd, 'refs/heads/publish')).toBe(own);
    expect(own).not.toBe(first);
  });

  it('points a project without any commit at the branch, creating nothing', async () => {
    const cwd = await createTemporaryWorkingTree();

    await adoptBranchForPublishing(cwd, 'publish');

    expect(await headReference(cwd)).toBe('refs/heads/publish');
    expect(await readCommit(cwd, 'refs/heads/publish')).toBeNull();
  });
});

describe('isAlreadyPublished', () => {
  it('is true only for a remote holding nothing but the branch at the project’s commit', async () => {
    const { cwd, first } = await treeWithOneCommit();
    const other = 'b'.repeat(40);

    const answers = await Promise.all([
      isAlreadyPublished(cwd, 'main', `${first}\tHEAD\n${first}\trefs/heads/main\n`),
      isAlreadyPublished(cwd, 'main', ''),
      isAlreadyPublished(cwd, 'main', `${other}\trefs/heads/main\n`),
      isAlreadyPublished(cwd, 'main', `${first}\trefs/heads/main\n${first}\trefs/heads/other\n`),
      isAlreadyPublished(cwd, 'unborn', `${first}\trefs/heads/unborn\n`),
    ]);

    expect(answers).toEqual([true, false, false, false, false]);
  });
});
