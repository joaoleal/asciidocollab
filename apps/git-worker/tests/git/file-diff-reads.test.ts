import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { mkdir, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { GitCommandFailedError, ProjectId } from '@asciidocollab/domain';
import { FileDiffReads, parseNameStatusOutput } from '../../src/git/file-diff-reads.js';
import { commitAll, createTemporaryStorageRootWithProject } from '../helpers/temporary-git-repo.js';
import { createTestTemporaryDirectory } from '../helpers/temporary-directory.js';

const execFile = promisify(execFileCallback);

const PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440061');
const MAX = 1024;

/** Runs plain `git` for test setup (never the code under test). */
async function git(cwd: string, ...arguments_: string[]): Promise<string> {
  const { stdout } = await execFile('git', arguments_, { cwd });
  return stdout.trim();
}

async function write(cwd: string, file: string, content: string | Buffer): Promise<void> {
  await mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
  await writeFile(path.join(cwd, file), content);
}

interface Fixture {
  reads: FileDiffReads;
  cwd: string;
  storageRoot: string;
}

async function fixture(): Promise<Fixture> {
  const storageRoot = await createTemporaryStorageRootWithProject(PROJECT.value);
  const cwd = path.join(storageRoot, PROJECT.value);
  await git(cwd, 'config', 'commit.gpgsign', 'false');
  return { reads: new FileDiffReads(storageRoot), cwd, storageRoot };
}

const cleanups: string[] = [];
afterEach(async () => {
  for (const directory of cleanups.splice(0)) await rm(directory, { recursive: true, force: true });
});

async function withRepo(): Promise<Fixture> {
  const created = await fixture();
  cleanups.push(created.storageRoot);
  return created;
}

describe('parseNameStatusOutput', () => {
  test('maps every status letter, renames and copies carrying their source path', () => {
    const output = ['M', 'a.adoc', 'A', 'b.adoc', 'D', 'c.adoc', 'T', 'd.adoc', 'R087', 'old.adoc', 'new.adoc', 'C100', 'src.adoc', 'copy.adoc', 'U', 'e.adoc', ''].join('\0');

    expect(parseNameStatusOutput(output)).toEqual([
      { path: 'a.adoc', changeType: 'modified' },
      { path: 'b.adoc', changeType: 'added' },
      { path: 'c.adoc', changeType: 'removed' },
      { path: 'd.adoc', changeType: 'modified' },
      { path: 'new.adoc', oldPath: 'old.adoc', changeType: 'renamed' },
      { path: 'copy.adoc', oldPath: 'src.adoc', changeType: 'copied' },
      { path: 'e.adoc', changeType: 'modified' },
    ]);
  });

  test('returns nothing for empty output and skips an unknown status letter', () => {
    expect(parseNameStatusOutput('')).toEqual([]);
    expect(parseNameStatusOutput(['X', 'odd.adoc', 'M', 'ok.adoc', ''].join('\0'))).toEqual([
      { path: 'ok.adoc', changeType: 'modified' },
    ]);
  });
});

describe('FileDiffReads.listChangedFiles', () => {
  test('lists a root commit as every file added', async () => {
    const { reads, cwd } = await withRepo();
    await write(cwd, 'b.adoc', 'b');
    await write(cwd, 'a.adoc', 'a');
    await commitAll(cwd, 'root');

    const result = await reads.listChangedFiles(PROJECT, { commit: await git(cwd, 'rev-parse', 'HEAD') });

    expect(result).toEqual({
      success: true,
      value: [
        { path: 'a.adoc', changeType: 'added' },
        { path: 'b.adoc', changeType: 'added' },
      ],
    });
  });

  test("lists a commit's additions, modifications, removals and renames against its parent", async () => {
    const { reads, cwd } = await withRepo();
    await write(cwd, 'keep.adoc', 'keep\n');
    await write(cwd, 'gone.adoc', 'gone\n');
    await write(cwd, 'old-name.adoc', 'a long enough body for rename detection\nline two\nline three\n');
    await commitAll(cwd, 'base');
    await write(cwd, 'keep.adoc', 'changed\n');
    await unlink(path.join(cwd, 'gone.adoc'));
    await git(cwd, 'mv', 'old-name.adoc', 'new-name.adoc');
    await write(cwd, 'docs/fresh.adoc', 'fresh\n');
    await commitAll(cwd, 'change');

    const result = await reads.listChangedFiles(PROJECT, { commit: await git(cwd, 'rev-parse', 'HEAD') });

    expect(result).toEqual({
      success: true,
      value: [
        { path: 'docs/fresh.adoc', changeType: 'added' },
        { path: 'gone.adoc', changeType: 'removed' },
        { path: 'keep.adoc', changeType: 'modified' },
        { path: 'new-name.adoc', oldPath: 'old-name.adoc', changeType: 'renamed' },
      ],
    });
  });

  test('lists a merge commit against its first parent only', async () => {
    const { reads, cwd } = await withRepo();
    await write(cwd, 'base.adoc', 'base\n');
    await commitAll(cwd, 'base');
    await git(cwd, 'checkout', '-q', '-b', 'side');
    await write(cwd, 'side.adoc', 'side\n');
    await commitAll(cwd, 'side');
    await git(cwd, 'checkout', '-q', 'main');
    await write(cwd, 'main.adoc', 'main\n');
    await commitAll(cwd, 'main');
    await git(cwd, 'merge', '-q', '--no-ff', '--no-edit', 'side');

    const result = await reads.listChangedFiles(PROJECT, { commit: await git(cwd, 'rev-parse', 'HEAD') });

    expect(result).toEqual({ success: true, value: [{ path: 'side.adoc', changeType: 'added' }] });
  });

  test('lists the working tree against HEAD, untracked files as added and ignored ones left out', async () => {
    const { reads, cwd } = await withRepo();
    await write(cwd, '.gitignore', 'build/\n');
    await write(cwd, 'edited.adoc', 'one\n');
    await write(cwd, 'deleted.adoc', 'two\n');
    await commitAll(cwd, 'base');
    await write(cwd, 'edited.adoc', 'one, edited\n');
    await unlink(path.join(cwd, 'deleted.adoc'));
    await write(cwd, 'untracked.adoc', 'new\n');
    await write(cwd, 'build/out.html', '<p>');

    const result = await reads.listChangedFiles(PROJECT, {});

    expect(result).toEqual({
      success: true,
      value: [
        { path: 'deleted.adoc', changeType: 'removed' },
        { path: 'edited.adoc', changeType: 'modified' },
        { path: 'untracked.adoc', changeType: 'added' },
      ],
    });
  });

  test('lists every file as added in a repository with no commit yet', async () => {
    const { reads, cwd } = await withRepo();
    await write(cwd, 'first.adoc', 'x');

    const result = await reads.listChangedFiles(PROJECT, {});

    expect(result).toEqual({ success: true, value: [{ path: 'first.adoc', changeType: 'added' }] });
  });

  test('refuses an unknown commit', async () => {
    const { reads, cwd } = await withRepo();
    await write(cwd, 'a.adoc', 'a');
    await commitAll(cwd, 'root');

    const result = await reads.listChangedFiles(PROJECT, { commit: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef' });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(GitCommandFailedError);
  });
});

/** Commits `doc.adoc` twice (before, then after) and returns the second commit's hash. */
async function twoCommits(cwd: string, before: string | Buffer, after: string | Buffer): Promise<string> {
  await write(cwd, 'doc.adoc', before);
  await commitAll(cwd, 'before');
  await write(cwd, 'doc.adoc', after);
  await commitAll(cwd, 'after');
  return git(cwd, 'rev-parse', 'HEAD');
}

describe('FileDiffReads.readFileVersions', () => {
  test("reads a commit's file before and after, in full", async () => {
    const { reads, cwd } = await withRepo();
    const commit = await twoCommits(cwd, '= Title\n\nold\n', '= Title\n\nnew\n');

    const result = await reads.readFileVersions(PROJECT, { commit, path: 'doc.adoc', maxBytes: MAX });

    expect(result).toEqual({
      success: true,
      value: {
        old: { kind: 'text', content: '= Title\n\nold\n' },
        new: { kind: 'text', content: '= Title\n\nnew\n' },
      },
    });
  });

  test('reads a root commit with no old side', async () => {
    const { reads, cwd } = await withRepo();
    await write(cwd, 'doc.adoc', 'first');
    await commitAll(cwd, 'root');

    const result = await reads.readFileVersions(PROJECT, {
      commit: await git(cwd, 'rev-parse', 'HEAD'),
      path: 'doc.adoc',
      maxBytes: MAX,
    });

    expect(result).toEqual({ success: true, value: { old: { kind: 'absent' }, new: { kind: 'text', content: 'first' } } });
  });

  test("reads a renamed file's old side from its previous path", async () => {
    const { reads, cwd } = await withRepo();
    await write(cwd, 'old.adoc', 'body');
    await commitAll(cwd, 'base');
    await git(cwd, 'mv', 'old.adoc', 'new.adoc');
    await commitAll(cwd, 'rename');

    const result = await reads.readFileVersions(PROJECT, {
      commit: await git(cwd, 'rev-parse', 'HEAD'),
      path: 'new.adoc',
      oldPath: 'old.adoc',
      maxBytes: MAX,
    });

    expect(result).toEqual({
      success: true,
      value: { old: { kind: 'text', content: 'body' }, new: { kind: 'text', content: 'body' } },
    });
  });

  test('classifies a side holding a NUL byte, or bytes that are not UTF-8, as binary', async () => {
    const { reads, cwd } = await withRepo();
    const commit = await twoCommits(cwd, Buffer.from([0x89, 0x50, 0x00, 0x47]), Buffer.from([0xFF, 0xFE, 0x41]));

    const result = await reads.readFileVersions(PROJECT, { commit, path: 'doc.adoc', maxBytes: MAX });

    expect(result).toEqual({ success: true, value: { old: { kind: 'binary' }, new: { kind: 'binary' } } });
  });

  test('reports a side over the size cap as too large without reading it', async () => {
    const { reads, cwd } = await withRepo();
    const commit = await twoCommits(cwd, 'small', 'x'.repeat(MAX + 1));

    const result = await reads.readFileVersions(PROJECT, { commit, path: 'doc.adoc', maxBytes: MAX });

    expect(result).toEqual({
      success: true,
      value: { old: { kind: 'text', content: 'small' }, new: { kind: 'tooLarge' } },
    });
  });

  test('reads the working tree against HEAD, and an untracked or deleted file as one-sided', async () => {
    const { reads, cwd } = await withRepo();
    await write(cwd, 'doc.adoc', 'committed');
    await write(cwd, 'doomed.adoc', 'bye');
    await commitAll(cwd, 'base');
    await write(cwd, 'doc.adoc', 'on disk');
    await write(cwd, 'fresh.adoc', 'brand new');
    await unlink(path.join(cwd, 'doomed.adoc'));

    expect(await reads.readFileVersions(PROJECT, { path: 'doc.adoc', maxBytes: MAX })).toEqual({
      success: true,
      value: { old: { kind: 'text', content: 'committed' }, new: { kind: 'text', content: 'on disk' } },
    });
    expect(await reads.readFileVersions(PROJECT, { path: 'fresh.adoc', maxBytes: MAX })).toEqual({
      success: true,
      value: { old: { kind: 'absent' }, new: { kind: 'text', content: 'brand new' } },
    });
    expect(await reads.readFileVersions(PROJECT, { path: 'doomed.adoc', maxBytes: MAX })).toEqual({
      success: true,
      value: { old: { kind: 'text', content: 'bye' }, new: { kind: 'absent' } },
    });
  });

  test('reports an oversized working-tree file as too large', async () => {
    const { reads, cwd } = await withRepo();
    await write(cwd, 'big.adoc', 'y'.repeat(MAX + 1));

    const result = await reads.readFileVersions(PROJECT, { path: 'big.adoc', maxBytes: MAX });

    expect(result).toEqual({ success: true, value: { old: { kind: 'absent' }, new: { kind: 'tooLarge' } } });
  });

  test('never follows a working-tree symlink out of the repository', async () => {
    const { reads, cwd } = await withRepo();
    const outside = await createTestTemporaryDirectory('git-worker-test-outside-');
    cleanups.push(outside);
    await writeFile(path.join(outside, 'secret.txt'), 'secret');
    await symlink(outside, path.join(cwd, 'escape'));

    const result = await reads.readFileVersions(PROJECT, { path: 'escape/secret.txt', maxBytes: MAX });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(GitCommandFailedError);
  });

  test.each([['../outside.adoc'], ['/etc/passwd']])('refuses the path %s that leaves the working tree', async (unsafe) => {
    const { reads } = await withRepo();

    const result = await reads.readFileVersions(PROJECT, { path: unsafe, maxBytes: MAX });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(GitCommandFailedError);
  });

  test('refuses an unknown commit', async () => {
    const { reads, cwd } = await withRepo();
    await write(cwd, 'a.adoc', 'a');
    await commitAll(cwd, 'root');

    const result = await reads.readFileVersions(PROJECT, {
      commit: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
      path: 'a.adoc',
      maxBytes: MAX,
    });

    expect(result.success).toBe(false);
  });
});
