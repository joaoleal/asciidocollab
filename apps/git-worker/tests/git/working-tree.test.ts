import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { access, mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ProjectId } from '@asciidocollab/domain';
import {
  STALE_GIT_LOCK_AGE_MS,
  recoverInterruptedGitState,
  resolveWorkingTreePath,
  stageAllProjectContent,
} from '../../src/git/working-tree.js';
import { commitAll, createTemporaryWorkingTree } from '../helpers/temporary-git-repo.js';
import { createTestTemporaryDirectory } from '../helpers/temporary-directory.js';

const execFile = promisify(execFileCallback);

/** Runs plain `git` for test setup and inspection (never the hardened wrapper under test). */
async function git(cwd: string, arguments_: string[]): Promise<string> {
  const { stdout } = await execFile('git', arguments_, { cwd });
  return stdout;
}

/** Lists the index's unmerged (conflict-stage) entries, empty when there are none. */
async function unmergedEntries(cwd: string): Promise<string> {
  const listing = await git(cwd, ['ls-files', '--unmerged']);
  return listing.trim();
}

/** Runs plain `git` expecting a non-zero exit (a conflicting merge or stash pop), swallowing it. */
async function gitExpectingFailure(cwd: string, arguments_: string[]): Promise<void> {
  await execFile('git', arguments_, { cwd }).then(
    () => {
      throw new Error(`expected git ${arguments_.join(' ')} to fail`);
    },
    () => undefined,
  );
}

/** Backdates a file's modification time by `ageMs` relative to `now`. */
async function age(file: string, now: number, ageMs: number): Promise<void> {
  const when = new Date(now - ageMs);
  await utimes(file, when, when);
}

/**
 * Builds a working tree on `main` whose `other` branch changes `shared.adoc` differently from
 * `main`, so merging or stash-popping across the two conflicts on that file.
 */
async function createDivergedWorkingTree(): Promise<string> {
  const cwd = await createTemporaryWorkingTree();
  await writeFile(path.join(cwd, 'shared.adoc'), 'base\n');
  await commitAll(cwd, 'base');
  await git(cwd, ['checkout', '-q', '-b', 'other']);
  await writeFile(path.join(cwd, 'shared.adoc'), 'other side\n');
  await commitAll(cwd, 'other');
  await git(cwd, ['checkout', '-q', 'main']);
  await writeFile(path.join(cwd, 'shared.adoc'), 'main side\n');
  await commitAll(cwd, 'main');
  return cwd;
}

describe('resolveWorkingTreePath', () => {
  it('joins the storage root and the project id', () => {
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440040');

    expect(resolveWorkingTreePath('/var/storage', projectId)).toBe(`/var/storage/${projectId.value}`);
  });
});

describe('recoverInterruptedGitState', () => {
  it('leaves uncommitted modifications, new untracked files and ignored files exactly as they are', async () => {
    const cwd = await createTemporaryWorkingTree();
    await writeFile(path.join(cwd, '.gitignore'), '*.tmp\n');
    await writeFile(path.join(cwd, 'closed.adoc'), 'committed\n');
    await commitAll(cwd, 'init');

    await writeFile(path.join(cwd, 'closed.adoc'), 'edited by a collaborative write-back\n');
    await writeFile(path.join(cwd, 'new-chapter.adoc'), 'created in the editor, never committed\n');
    await writeFile(path.join(cwd, 'upload.tmp'), 'ignored scratch\n');
    await mkdir(path.join(cwd, '.collab'), { recursive: true });
    await writeFile(path.join(cwd, '.collab', 'state.bin'), 'live collaboration state');

    await recoverInterruptedGitState(cwd);

    await expect(readFile(path.join(cwd, 'closed.adoc'), 'utf8')).resolves.toBe(
      'edited by a collaborative write-back\n',
    );
    await expect(readFile(path.join(cwd, 'new-chapter.adoc'), 'utf8')).resolves.toBe(
      'created in the editor, never committed\n',
    );
    await expect(readFile(path.join(cwd, 'upload.tmp'), 'utf8')).resolves.toBe('ignored scratch\n');
    await expect(readFile(path.join(cwd, '.collab', 'state.bin'), 'utf8')).resolves.toBe('live collaboration state');
  });

  it('removes lock files a crashed job left behind, but not one young enough to belong to a live git process', async () => {
    const cwd = await createTemporaryWorkingTree();
    await writeFile(path.join(cwd, 'tracked.adoc'), 'committed\n');
    await commitAll(cwd, 'init');
    const now = Date.now();
    const staleIndexLock = path.join(cwd, '.git', 'index.lock');
    const staleReferenceLock = path.join(cwd, '.git', 'refs', 'heads', 'main.lock');
    await writeFile(staleIndexLock, '');
    await writeFile(staleReferenceLock, '');
    await age(staleIndexLock, now, STALE_GIT_LOCK_AGE_MS + 1000);
    await age(staleReferenceLock, now, STALE_GIT_LOCK_AGE_MS + 1000);

    await recoverInterruptedGitState(cwd, now);

    await expect(access(staleIndexLock)).rejects.toThrow();
    await expect(access(staleReferenceLock)).rejects.toThrow();
    // The repository is usable again: a command that needs the index lock succeeds.
    await expect(git(cwd, ['add', '-A'])).resolves.toBeDefined();

    const freshIndexLock = path.join(cwd, '.git', 'index.lock');
    await writeFile(freshIndexLock, '');
    await age(freshIndexLock, now, 1000);
    await recoverInterruptedGitState(cwd, now);
    await expect(access(freshIndexLock)).resolves.toBeUndefined();
  });

  it('aborts a merge an interrupted job left in progress, keeping unrelated uncommitted work', async () => {
    const cwd = await createDivergedWorkingTree();
    await gitExpectingFailure(cwd, ['merge', '--no-edit', 'other']);
    await expect(access(path.join(cwd, '.git', 'MERGE_HEAD'))).resolves.toBeUndefined();
    await writeFile(path.join(cwd, 'untracked.adoc'), 'new work\n');

    await recoverInterruptedGitState(cwd);

    await expect(access(path.join(cwd, '.git', 'MERGE_HEAD'))).rejects.toThrow();
    expect(await unmergedEntries(cwd)).toBe('');
    await expect(readFile(path.join(cwd, 'shared.adoc'), 'utf8')).resolves.toBe('main side\n');
    await expect(readFile(path.join(cwd, 'untracked.adoc'), 'utf8')).resolves.toBe('new work\n');
  });

  it('clears the unmerged entries an interrupted conflicted stash pop left, while the stash still holds the shelved edits', async () => {
    const cwd = await createDivergedWorkingTree();
    await writeFile(path.join(cwd, 'shared.adoc'), 'shelved edit\n');
    await git(cwd, ['stash', 'push', '-q']);
    await git(cwd, ['checkout', '-q', 'other']);
    await gitExpectingFailure(cwd, ['stash', 'pop']);
    expect(await unmergedEntries(cwd)).not.toBe('');

    await recoverInterruptedGitState(cwd);

    expect(await unmergedEntries(cwd)).toBe('');
    await expect(readFile(path.join(cwd, 'shared.adoc'), 'utf8')).resolves.toBe('other side\n');
    expect(await git(cwd, ['show', 'stash@{0}:shared.adoc'])).toBe('shelved edit\n');
  });

  // An INITIALIZE that died after `git init` leaves a repository with no commits over the project's
  // never-committed files; its retry must find every one of them still there.
  it('keeps every file of a repository with no commits yet (an interrupted initialize)', async () => {
    const cwd = await createTemporaryWorkingTree();
    await writeFile(path.join(cwd, 'index.adoc'), '= Handbook\n');

    await expect(recoverInterruptedGitState(cwd)).resolves.toBeUndefined();

    await expect(readFile(path.join(cwd, 'index.adoc'), 'utf8')).resolves.toBe('= Handbook\n');
  });

  it('resolves without touching anything when the working tree is not a git repository yet', async () => {
    const directory = await createTestTemporaryDirectory('git-worker-test-nogit-');
    await writeFile(path.join(directory, 'index.adoc'), '= Handbook\n');

    await expect(recoverInterruptedGitState(directory)).resolves.toBeUndefined();

    await expect(readFile(path.join(directory, 'index.adoc'), 'utf8')).resolves.toBe('= Handbook\n');
  });

  it('resolves without throwing when the working tree directory does not exist at all', async () => {
    const parent = await createTestTemporaryDirectory('git-worker-test-missing-');

    await expect(recoverInterruptedGitState(path.join(parent, 'not-created-yet'))).resolves.toBeUndefined();
  });
});

describe('stageAllProjectContent', () => {
  it('stages modifications, deletions and new files, but never the platform-internal paths', async () => {
    const cwd = await createTemporaryWorkingTree();
    await writeFile(path.join(cwd, 'kept.adoc'), 'v1\n');
    await writeFile(path.join(cwd, 'removed.adoc'), 'gone soon\n');
    await commitAll(cwd, 'init');

    await writeFile(path.join(cwd, 'kept.adoc'), 'v2\n');
    await rm(path.join(cwd, 'removed.adoc'));
    await mkdir(path.join(cwd, 'chapters'), { recursive: true });
    await writeFile(path.join(cwd, 'chapters', 'new.adoc'), 'new\n');
    await writeFile(path.join(cwd, 'chapters', 'atomic-write.tmp'), 'temp\n');
    await mkdir(path.join(cwd, '.collab'), { recursive: true });
    await writeFile(path.join(cwd, '.collab', 'state.bin'), 'yjs');

    await stageAllProjectContent(cwd);

    const listing = await git(cwd, ['diff', '--cached', '--name-status']);
    const staged = listing.trim().split('\n').toSorted();
    expect(staged).toEqual(['A\tchapters/new.adoc', 'D\tremoved.adoc', 'M\tkept.adoc']);
  });
});
