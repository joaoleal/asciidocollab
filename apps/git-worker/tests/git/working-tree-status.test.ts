import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { CommitHookRejectedError, GitCommandFailedError, ProjectId, WorkingTreeMissingError } from '@asciidocollab/domain';
import { RealGitCommandRunner } from '../../src/git/git-command-runner.js';
import {
  commitAll,
  createTemporaryStorageRootWithProject,
  createTemporaryStorageRootWithUninitializedProject,
} from '../helpers/temporary-git-repo.js';
import { createTestTemporaryDirectory } from '../helpers/temporary-directory.js';

const execFile = promisify(execFileCallback);

const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440701');
const AUTHOR = { name: 'Ada Editor', email: 'ada@example.com' };

/** Runs plain `git` for setup and inspection — NOT the hardened wrapper under test. */
async function git(cwd: string, arguments_: string[]): Promise<string> {
  const result = await execFile('git', arguments_, { cwd });
  return result.stdout;
}

/** A project working tree with one initial commit, plus a runner over its storage root. */
async function projectWithHistory(files: Record<string, string>): Promise<{ cwd: string; runner: RealGitCommandRunner }> {
  const storageRoot = await createTemporaryStorageRootWithProject(PROJECT_ID.value);
  const cwd = path.join(storageRoot, PROJECT_ID.value);
  // A signing key configured globally would otherwise make every setup commit depend on gpg.
  await git(cwd, ['config', 'commit.gpgsign', 'false']);
  for (const [relativePath, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(cwd, relativePath)), { recursive: true });
    await writeFile(path.join(cwd, relativePath), content);
  }
  await commitAll(cwd, 'initial');
  return { cwd, runner: new RealGitCommandRunner(storageRoot, []) };
}

/** The index exactly as git sees it: every entry's mode, blob and stage, plus what is staged. */
async function indexState(cwd: string): Promise<string> {
  return `${await git(cwd, ['ls-files', '--stage'])}\n--\n${await git(cwd, ['diff', '--cached', '--name-status'])}`;
}

/** Installs a pre-commit hook that refuses every commit, as a project's own hook might. */
async function refuseEveryCommit(cwd: string): Promise<void> {
  await writeFile(path.join(cwd, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
}

const PARAGRAPHS = Array.from({ length: 12 }, (_, index) => `Paragraph ${index} with enough text to be similar.`).join('\n');

describe('reading a project working tree status (real git)', () => {
  it('reports a project directory holding files but no repository as needing re-attachment', async () => {
    const storageRoot = await createTemporaryStorageRootWithUninitializedProject(PROJECT_ID.value, async (tree) => {
      await writeFile(path.join(tree, 'guide.adoc'), 'guide\n');
    });

    const result = await new RealGitCommandRunner(storageRoot, []).getStatus(PROJECT_ID);

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(WorkingTreeMissingError);
  });

  it('reports a project with no directory at all as needing re-attachment', async () => {
    const storageRoot = await createTestTemporaryDirectory('git-worker-test-storage-empty-');

    const result = await new RealGitCommandRunner(storageRoot, []).getStatus(PROJECT_ID);

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(WorkingTreeMissingError);
  });

  it('never lists the platform\'s internal files, even in a repository whose .gitignore does not ignore them', async () => {
    // An imported repository keeps its own .gitignore, which knows nothing of the Yjs blob store or
    // the file store's temp files: status must leave them out regardless.
    const { cwd, runner } = await projectWithHistory({ '.gitignore': 'build/\n', 'guide.adoc': 'guide\n' });
    await mkdir(path.join(cwd, '.collab'), { recursive: true });
    await writeFile(path.join(cwd, '.collab', '6f1d2c3a-0000-4000-8000-000000000001'), 'yjs state');
    await writeFile(path.join(cwd, 'guide.adoc.tmp'), 'partial write');
    await mkdir(path.join(cwd, 'docs', '.collab'), { recursive: true });
    await writeFile(path.join(cwd, 'docs', '.collab', 'nested'), 'yjs state');
    await writeFile(path.join(cwd, 'new.adoc'), 'new\n');

    const result = await runner.getStatus(PROJECT_ID);

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value.changes).toEqual([{ path: 'new.adoc', changeType: 'added', state: 'untracked' }]);
  });

  it('reports renames and copies with their origin, and paths with spaces and non-ASCII characters verbatim', async () => {
    const { cwd, runner } = await projectWithHistory({
      'chapter one.adoc': `${PARAGRAPHS}\n`,
      'source.adoc': `${PARAGRAPHS}\nsource\n`,
      'doomed file.adoc': 'bye\n',
    });

    await git(cwd, ['mv', 'chapter one.adoc', 'capítulo uno.adoc']);
    await writeFile(path.join(cwd, 'copy of source.adoc'), `${PARAGRAPHS}\nsource\n`);
    await writeFile(path.join(cwd, 'source.adoc'), `${PARAGRAPHS}\nsource, edited\n`);
    await git(cwd, ['add', 'copy of source.adoc', 'source.adoc']);
    await git(cwd, ['rm', '-q', 'doomed file.adoc']);

    const result = await runner.getStatus(PROJECT_ID);

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value.currentBranch).toBe('main');
    expect(result.value.changes).toEqual(
      expect.arrayContaining([
        { path: 'capítulo uno.adoc', previousPath: 'chapter one.adoc', changeType: 'renamed', state: 'staged' },
        { path: 'copy of source.adoc', previousPath: 'source.adoc', changeType: 'copied', state: 'staged' },
        { path: 'source.adoc', changeType: 'modified', state: 'staged' },
        { path: 'doomed file.adoc', changeType: 'removed', state: 'staged' },
      ]),
    );
    expect(result.value.changes).toHaveLength(4);
    expect(result.value.ignored).toBeUndefined();
  });

  it('lists every file of a brand-new folder rather than the folder alone', async () => {
    const { cwd, runner } = await projectWithHistory({ 'index.adoc': 'hello\n' });
    await mkdir(path.join(cwd, 'new part', 'deeper'), { recursive: true });
    await writeFile(path.join(cwd, 'new part', 'one.adoc'), '1\n');
    await writeFile(path.join(cwd, 'new part', 'deeper', 'two.adoc'), '2\n');

    const result = await runner.getStatus(PROJECT_ID);

    expect(result.success && result.value.changes.toSorted((a, b) => a.path.localeCompare(b.path))).toEqual([
      { path: 'new part/deeper/two.adoc', changeType: 'added', state: 'untracked' },
      { path: 'new part/one.adoc', changeType: 'added', state: 'untracked' },
    ]);
  });

  it('lists ignored paths only when asked, collapsing a wholly ignored folder into one entry', async () => {
    const { cwd, runner } = await projectWithHistory({ '.gitignore': '*.log\nbuild/\n', 'index.adoc': 'hello\n' });
    await writeFile(path.join(cwd, 'debug run.log'), 'noise\n');
    await mkdir(path.join(cwd, 'build'), { recursive: true });
    await writeFile(path.join(cwd, 'build', 'a.o'), 'a');
    await writeFile(path.join(cwd, 'build', 'b.o'), 'b');

    const withoutIgnored = await runner.getStatus(PROJECT_ID);
    const withIgnored = await runner.getStatus(PROJECT_ID, { includeIgnored: true });

    expect(withoutIgnored.success && withoutIgnored.value.ignored).toBeUndefined();
    expect(withIgnored.success && withIgnored.value.changes).toEqual([]);
    expect(withIgnored.success && withIgnored.value.ignored).toEqual({
      paths: expect.arrayContaining(['build/', 'debug run.log']),
      truncated: false,
      totalCount: 2,
    });
    expect(withIgnored.success && withIgnored.value.ignored?.paths).toHaveLength(2);
  });

  it('lists a folder holding only ignored files as one entry, however many files it has', async () => {
    // `*.log` ignores each file on its own, not the folder: a log folder or a dependency tree still
    // has to come back as a single entry, or the listing grows with every file in it.
    const { cwd, runner } = await projectWithHistory({ '.gitignore': '*.log\nnode_modules/\n', 'index.adoc': 'hello\n' });
    await mkdir(path.join(cwd, 'logs', 'nightly'), { recursive: true });
    await Promise.all(
      Array.from({ length: 300 }, (_, index) => writeFile(path.join(cwd, 'logs', 'nightly', `run-${index}.log`), 'x')),
    );
    for (let index = 0; index < 50; index += 1) {
      await mkdir(path.join(cwd, 'node_modules', `package-${index}`, 'lib'), { recursive: true });
      await writeFile(path.join(cwd, 'node_modules', `package-${index}`, 'lib', 'index.js'), 'x');
    }
    await writeFile(path.join(cwd, 'notes.log'), 'x');

    const result = await runner.getStatus(PROJECT_ID, { includeIgnored: true });

    expect(result.success && result.value.ignored).toEqual({
      paths: ['logs/', 'node_modules/', 'notes.log'],
      truncated: false,
      totalCount: 3,
    });
  });

  it('never lists the platform\'s internal files as ignored', async () => {
    const { cwd, runner } = await projectWithHistory({ '.gitignore': '.collab/\nbuild/\n', 'index.adoc': 'hello\n' });
    await mkdir(path.join(cwd, '.collab'), { recursive: true });
    await writeFile(path.join(cwd, '.collab', '6f1d2c3a-0000-4000-8000-000000000001'), 'yjs state');
    await mkdir(path.join(cwd, 'build'), { recursive: true });
    await writeFile(path.join(cwd, 'build', 'out.html'), 'x');

    const result = await runner.getStatus(PROJECT_ID, { includeIgnored: true });

    expect(result.success && result.value.ignored?.paths).toEqual(['build/']);
  });
});

describe('committing only some of the staged changes (real git)', () => {
  it('records just the named paths and leaves every other staged change staged', async () => {
    const { cwd, runner } = await projectWithHistory({ 'a.adoc': 'a\n', 'b [draft]*.adoc': 'b\n' });
    await writeFile(path.join(cwd, 'a.adoc'), 'a, edited\n');
    await writeFile(path.join(cwd, 'b [draft]*.adoc'), 'b, edited\n');
    await git(cwd, ['add', '-A']);

    const result = await runner.commit(PROJECT_ID, {
      message: 'Only the draft',
      author: AUTHOR,
      flush: [],
      paths: ['b [draft]*.adoc'],
    });

    expect(result.success).toBe(true);
    const committed = await git(cwd, ['show', '--name-only', '--format=', 'HEAD']);
    expect(committed.trim()).toBe('b [draft]*.adoc');
    const stillStaged = await git(cwd, ['diff', '--cached', '--name-only']);
    expect(stillStaged.trim()).toBe('a.adoc');
  });

  it('records a rename whole when both of its paths are named', async () => {
    const { cwd, runner } = await projectWithHistory({ 'old.adoc': `${PARAGRAPHS}\n`, 'other.adoc': 'x\n' });
    await git(cwd, ['mv', 'old.adoc', 'new.adoc']);
    await writeFile(path.join(cwd, 'other.adoc'), 'x, edited\n');
    await git(cwd, ['add', 'other.adoc']);

    const result = await runner.commit(PROJECT_ID, {
      message: 'Move it',
      author: AUTHOR,
      flush: [],
      paths: ['new.adoc', 'old.adoc'],
    });

    expect(result.success).toBe(true);
    const committed = await git(cwd, ['show', '--name-status', '--find-renames', '--format=', 'HEAD']);
    expect(committed.trim()).toMatch(/^R\d+\told\.adoc\tnew\.adoc$/);
    const stillStaged = await git(cwd, ['diff', '--cached', '--name-only']);
    expect(stillStaged.trim()).toBe('other.adoc');
  });
});

describe('a file moved outside git, the way the project file tree moves it (real git)', () => {
  it('is reported as one rename from its old path, not a deletion plus an untracked file', async () => {
    const { cwd, runner } = await projectWithHistory({ 'old name.adoc': `${PARAGRAPHS}\n`, 'other.adoc': 'x\n' });
    await rename(path.join(cwd, 'old name.adoc'), path.join(cwd, 'new name.adoc'));
    await writeFile(path.join(cwd, 'brand new.adoc'), 'nothing like the moved file\n');

    const result = await runner.getStatus(PROJECT_ID);

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value.changes.toSorted((a, b) => a.path.localeCompare(b.path))).toEqual([
      { path: 'brand new.adoc', changeType: 'added', state: 'untracked' },
      { path: 'new name.adoc', previousPath: 'old name.adoc', changeType: 'renamed', state: 'unstaged' },
    ]);
  });

  it('is still paired with its old path when its content was edited after the move', async () => {
    const { cwd, runner } = await projectWithHistory({ 'chapters/old.adoc': `${PARAGRAPHS}\n` });
    await mkdir(path.join(cwd, 'moved'), { recursive: true });
    await rename(path.join(cwd, 'chapters', 'old.adoc'), path.join(cwd, 'moved', 'new.adoc'));
    await writeFile(path.join(cwd, 'moved', 'new.adoc'), `${PARAGRAPHS}\nOne more line.\n`);

    const result = await runner.getStatus(PROJECT_ID);

    expect(result.success && result.value.changes).toEqual([
      { path: 'moved/new.adoc', previousPath: 'chapters/old.adoc', changeType: 'renamed', state: 'unstaged' },
    ]);
  });

  it('is detected without leaving anything behind in the index', async () => {
    const { cwd, runner } = await projectWithHistory({ 'old.adoc': `${PARAGRAPHS}\n`, 'kept.adoc': 'k\n' });
    await writeFile(path.join(cwd, 'kept.adoc'), 'k, staged edit\n');
    await git(cwd, ['add', 'kept.adoc']);
    await rename(path.join(cwd, 'old.adoc'), path.join(cwd, 'new.adoc'));
    const before = await indexState(cwd);

    const result = await runner.getStatus(PROJECT_ID);

    expect(result.success).toBe(true);
    expect(await indexState(cwd)).toBe(before);
  });

  it('commits as a rename, both sides, when only the moved file is selected', async () => {
    const { cwd, runner } = await projectWithHistory({ 'old.adoc': `${PARAGRAPHS}\n`, 'other.adoc': 'x\n' });
    await rename(path.join(cwd, 'old.adoc'), path.join(cwd, 'new.adoc'));
    await writeFile(path.join(cwd, 'other.adoc'), 'x, edited and left out\n');

    // Exactly what the commit use case hands the runner for a selected unstaged rename: both of its
    // paths staged, and both named in the partial commit.
    const staged = await runner.stage(PROJECT_ID, ['new.adoc', 'old.adoc']);
    const result = await runner.commit(PROJECT_ID, {
      message: 'Move it',
      author: AUTHOR,
      flush: [],
      paths: ['new.adoc', 'old.adoc'],
    });

    expect(staged.success).toBe(true);
    expect(result.success).toBe(true);
    const committed = await git(cwd, ['show', '--name-status', '--find-renames', '--format=', 'HEAD']);
    expect(committed.trim()).toMatch(/^R\d+\told\.adoc\tnew\.adoc$/);
    const after = await runner.getStatus(PROJECT_ID);
    expect(after.success && after.value.changes).toEqual([
      { path: 'other.adoc', changeType: 'modified', state: 'unstaged' },
    ]);
  });
});

describe('a commit git refuses leaves the index exactly as it was (real git)', () => {
  it('restores the index after staging and flushing for a commit the pre-commit hook refuses', async () => {
    const { cwd, runner } = await projectWithHistory({ 'a.adoc': 'a\n', 'b.adoc': 'b\n', 'c.adoc': 'c\n' });
    await writeFile(path.join(cwd, 'a.adoc'), 'a, staged before\n');
    await git(cwd, ['add', 'a.adoc']);
    await writeFile(path.join(cwd, 'b.adoc'), 'b, edited\n');
    await writeFile(path.join(cwd, 'new.adoc'), 'new\n');
    await refuseEveryCommit(cwd);
    const before = await indexState(cwd);

    const snapshot = await runner.captureIndex(PROJECT_ID);
    expect(snapshot.success).toBe(true);
    if (!snapshot.success) return;
    const staged = await runner.stage(PROJECT_ID, ['b.adoc', 'new.adoc']);
    const result = await runner.commit(PROJECT_ID, {
      message: 'Refused',
      author: AUTHOR,
      flush: [{ path: 'c.adoc', content: 'c, live text\n' }],
      paths: ['b.adoc', 'new.adoc', 'c.adoc'],
    });
    const restored = await runner.restoreIndex(PROJECT_ID, snapshot.value);

    expect(staged.success).toBe(true);
    expect(result.success).toBe(false);
    expect(restored.success).toBe(true);
    expect(await indexState(cwd)).toBe(before);
    const history = await git(cwd, ['log', '--format=%s']);
    expect(history.trim()).toBe('initial');
  });

  it('restores a repository that had no index at all to having none', async () => {
    const storageRoot = await createTemporaryStorageRootWithProject(PROJECT_ID.value);
    const cwd = path.join(storageRoot, PROJECT_ID.value);
    const runner = new RealGitCommandRunner(storageRoot, []);
    await writeFile(path.join(cwd, 'first.adoc'), 'first\n');
    await refuseEveryCommit(cwd);

    const snapshot = await runner.captureIndex(PROJECT_ID);
    expect(snapshot.success).toBe(true);
    if (!snapshot.success) return;
    await runner.stage(PROJECT_ID, ['first.adoc']);
    const result = await runner.commit(PROJECT_ID, { message: 'Refused', author: AUTHOR, flush: [] });
    const restored = await runner.restoreIndex(PROJECT_ID, snapshot.value);

    expect(result.success).toBe(false);
    expect(restored.success).toBe(true);
    const indexEntries = await git(cwd, ['ls-files', '--stage']);
    expect(indexEntries.trim()).toBe('');
    const status = await runner.getStatus(PROJECT_ID);
    expect(status.success && status.value.changes).toEqual([
      { path: 'first.adoc', changeType: 'added', state: 'untracked' },
    ]);
  });
});

describe('a commit a repository hook refuses says why (real git)', () => {
  it('reports the hook\'s first output line, without colour codes', async () => {
    const { cwd, runner } = await projectWithHistory({ 'a.adoc': 'a\n' });
    await writeFile(
      path.join(cwd, '.git', 'hooks', 'pre-commit'),
      '#!/bin/sh\necho\nprintf "\\033[31mCommit message must reference a ticket\\033[0m\\n" >&2\necho "second line" >&2\nexit 1\n',
      { mode: 0o755 },
    );
    await writeFile(path.join(cwd, 'a.adoc'), 'a, edited\n');
    await git(cwd, ['add', 'a.adoc']);

    const result = await runner.commit(PROJECT_ID, { message: 'Edit', author: AUTHOR, flush: [] });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toBeInstanceOf(CommitHookRejectedError);
    expect(result.error instanceof CommitHookRejectedError && result.error.hookMessage).toBe(
      'Commit message must reference a ticket',
    );
  });

  it('reports a commit-msg hook refusal the same way', async () => {
    const { cwd, runner } = await projectWithHistory({ 'a.adoc': 'a\n' });
    await writeFile(path.join(cwd, '.git', 'hooks', 'commit-msg'), '#!/bin/sh\necho "Use the imperative mood"\nexit 1\n', {
      mode: 0o755,
    });
    await writeFile(path.join(cwd, 'a.adoc'), 'a, edited\n');
    await git(cwd, ['add', 'a.adoc']);

    const result = await runner.commit(PROJECT_ID, { message: 'Edited', author: AUTHOR, flush: [] });

    expect(!result.success && result.error instanceof CommitHookRejectedError && result.error.hookMessage).toBe(
      'Use the imperative mood',
    );
  });

  it('keeps a failure no hook caused a plain failed command', async () => {
    const { runner } = await projectWithHistory({ 'a.adoc': 'a\n' });

    const result = await runner.commit(PROJECT_ID, { message: 'Nothing staged', author: AUTHOR, flush: [] });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toBeInstanceOf(GitCommandFailedError);
    expect(result.error).not.toBeInstanceOf(CommitHookRejectedError);
  });
});

describe('an amend git refuses leaves the index and the commit exactly as they were (real git)', () => {
  it('restores the index after flushing live content for an amend the pre-commit hook refuses', async () => {
    const { cwd, runner } = await projectWithHistory({ 'a.adoc': 'a\n', 'b.adoc': 'b\n' });
    await writeFile(path.join(cwd, 'a.adoc'), 'a, staged before\n');
    await git(cwd, ['add', 'a.adoc']);
    await writeFile(path.join(cwd, 'b.adoc'), 'b, edited but not staged\n');
    await refuseEveryCommit(cwd);
    const before = await indexState(cwd);
    const headBefore = await git(cwd, ['rev-parse', 'HEAD']);

    const snapshot = await runner.captureIndex(PROJECT_ID);
    expect(snapshot.success).toBe(true);
    if (!snapshot.success) return;
    const result = await runner.amendCommit(PROJECT_ID, {
      message: 'Refused amend',
      author: AUTHOR,
      flush: [{ path: 'a.adoc', content: 'a, live text\n' }],
    });
    const restored = await runner.restoreIndex(PROJECT_ID, snapshot.value);

    expect(result.success).toBe(false);
    expect(restored.success).toBe(true);
    expect(await indexState(cwd)).toBe(before);
    expect(await git(cwd, ['rev-parse', 'HEAD'])).toBe(headBefore);
    const history = await git(cwd, ['log', '--format=%s']);
    expect(history.trim()).toBe('initial');
  });
});
