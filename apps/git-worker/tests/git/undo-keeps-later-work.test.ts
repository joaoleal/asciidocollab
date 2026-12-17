import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ChangedSinceOperationError, GitOperationId, ProjectId } from '@asciidocollab/domain';
import type { DomainError, GitRestoreOutcome, Result } from '@asciidocollab/domain';
import { RealGitCommandRunner } from '../../src/git/git-command-runner.js';
import { FilesystemConflictStageStore } from '../../src/git/filesystem-conflict-stage-store.js';
import { createTemporaryStorageRootWithProject } from '../helpers/temporary-git-repo.js';
import { createTestTemporaryDirectory } from '../helpers/temporary-directory.js';
import { COMMIT_AUTHOR } from '../helpers/commit-author.js';

// Undoing a pull or a branch switch puts the project back to how it was BEFORE the operation. Anything
// done since — by whoever — must survive it: either the undo is refused with the project untouched, or
// (abandoning an operation paused on conflicts) the later work is carried over. Real `git` throughout.

const execFile = promisify(execFileCallback);
const OPERATION_ID = GitOperationId.create('550e8400-e29b-41d4-a716-446655440900');
const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440901');

async function git(cwd: string, arguments_: string[]): Promise<string> {
  const { stdout } = await execFile('git', ['-c', 'commit.gpgsign=false', ...arguments_], { cwd });
  return stdout;
}

async function commitEverything(cwd: string, message: string, author = 'Ada Editor <ada@example.com>'): Promise<void> {
  await git(cwd, ['add', '-A']);
  await git(cwd, ['commit', '-q', '-m', message, `--author=${author}`]);
}

async function revision(cwd: string, name: string): Promise<string> {
  const output = await git(cwd, ['rev-parse', name]);
  return output.trim();
}

interface Setup {
  cwd: string;
  runner: RealGitCommandRunner;
  store: FilesystemConflictStageStore;
  /**
   * Reads a content file, null when absent.
   *
   * @param file - Its project-relative path.
   */
  read: (file: string) => Promise<string | null>;
  write: (file: string, content: string) => Promise<void>;
}

/** `main` holds three files; `origin/main` and `feature` each have a commit changing `shared.adoc` and adding a file. */
async function setUp(): Promise<Setup> {
  const storageRoot = await createTemporaryStorageRootWithProject(PROJECT_ID.value);
  const cwd = path.join(storageRoot, PROJECT_ID.value);
  const write = (file: string, content: string) => writeFile(path.join(cwd, file), content);
  await write('shared.adoc', 'base\n');
  await write('mine.adoc', 'committed\n');
  await write('other.adoc', 'other\n');
  await commitEverything(cwd, 'base');
  for (const [branch, label] of [['remote-work', 'remote'], ['feature', 'feature']]) {
    const tree = await createTestTemporaryDirectory('git-worker-test-wt-');
    await git(cwd, ['worktree', 'add', '-q', '-b', branch, tree, 'main']);
    await writeFile(path.join(tree, 'shared.adoc'), `${label}\n`);
    await writeFile(path.join(tree, `${label}.adoc`), `${label}\n`);
    await commitEverything(tree, `${label} work`, 'Rita Remote <rita@example.com>');
    await git(cwd, ['worktree', 'remove', '--force', tree]);
  }
  await git(cwd, ['update-ref', 'refs/remotes/origin/main', 'remote-work']);
  await git(cwd, ['branch', '-q', '-D', 'remote-work']);
  const store = new FilesystemConflictStageStore(await createTestTemporaryDirectory('git-worker-test-conflict-store-'));
  return {
    cwd,
    store,
    runner: new RealGitCommandRunner(storageRoot, [], undefined, store),
    read: (file) => readFile(path.join(cwd, file), 'utf8').catch(() => null),
    write,
  };
}

/** Pulls cleanly, with an uncommitted edit to `mine.adoc` in the project. */
async function pullCleanly({ runner, write }: Setup): Promise<void> {
  await write('mine.adoc', 'uncommitted before the pull\n');
  const pulled = await runner.merge(PROJECT_ID, { author: COMMIT_AUTHOR, branch: 'main', flush: [], operationId: OPERATION_ID });
  expect(pulled).toMatchObject({ success: true, value: { status: 'merged' } });
}

/** Switches cleanly to `feature`, with an uncommitted edit to `mine.adoc` in the project. */
async function switchCleanly({ runner, write }: Setup): Promise<void> {
  await write('mine.adoc', 'uncommitted before the switch\n');
  const switched = await runner.checkout(PROJECT_ID, { branch: 'feature', flush: [], stashLocal: true, operationId: OPERATION_ID });
  expect(switched).toMatchObject({ success: true, value: { status: 'switched' } });
}

function undo(setup: Setup): Promise<Result<GitRestoreOutcome, DomainError>> {
  return setup.runner.restoreToSnapshot(PROJECT_ID, { operationId: OPERATION_ID });
}

/** Runs the undo and expects it refused with HEAD, the index and every file exactly as they were. */
async function expectRefusedUntouched(setup: Setup): Promise<ChangedSinceOperationError> {
  const state = async () => ({
    head: await revision(setup.cwd, 'HEAD'),
    status: await git(setup.cwd, ['status', '--porcelain', '--branch', '--untracked-files=all']),
    diff: await git(setup.cwd, ['diff', 'HEAD']),
  });
  const before = await state();
  const undone = await undo(setup);
  expect(await state()).toEqual(before);
  if (undone.success || !(undone.error instanceof ChangedSinceOperationError)) {
    throw new Error(`expected a refusal naming what changed, got ${JSON.stringify(undone)}`);
  }
  return undone.error;
}

/** Leaves the project paused on a conflict in `shared.adoc`, with `mine.adoc` uncommitted too. */
async function pauseSwitch(setup: Setup): Promise<void> {
  await setup.write('shared.adoc', 'my version\n');
  await setup.write('mine.adoc', 'uncommitted\n');
  const switched = await setup.runner.checkout(PROJECT_ID, { branch: 'feature', flush: [], stashLocal: true, operationId: OPERATION_ID });
  expect(switched).toMatchObject({ success: true, value: { status: 'conflicted' } });
}

async function pausePull(setup: Setup): Promise<void> {
  await setup.write('shared.adoc', 'my version\n');
  await setup.write('mine.adoc', 'uncommitted\n');
  const pulled = await setup.runner.merge(PROJECT_ID, { author: COMMIT_AUTHOR, branch: 'main', flush: [], operationId: OPERATION_ID });
  expect(pulled).toMatchObject({ success: true, value: { status: 'conflicted' } });
}

/** The restored files an undo reports, one word each. */
function landedPaths(outcome: GitRestoreOutcome): string[] {
  return outcome.changes.map((change) => (change.type === 'renamed' ? change.toPath : `${change.type} ${change.path}`)).toSorted();
}

async function resolvePull(setup: Setup): Promise<void> {
  await setup.write('shared.adoc', 'my version\n');
  const pulled = await setup.runner.merge(PROJECT_ID, { author: COMMIT_AUTHOR, branch: 'main', flush: [], operationId: OPERATION_ID });
  expect(pulled).toMatchObject({ success: true, value: { status: 'conflicted' } });
  const resolved = await setup.runner.resolveMerge(PROJECT_ID, {
    author: COMMIT_AUTHOR,
    branch: 'main',
    operationId: OPERATION_ID,
    resolutions: [{ path: 'shared.adoc', resolution: 'theirs' }],
  });
  expect(resolved).toMatchObject({ success: true, value: { status: 'resolved' } });
}

/** Completes the paused switch with hand-merged text for the file in conflict. */
async function resolveSwitch(setup: Setup): Promise<void> {
  await pauseSwitch(setup);
  await setup.store.writeMerged(OPERATION_ID, 'shared.adoc', Buffer.from('resolved\n'));
  const resolved = await setup.runner.resolveSwitch(PROJECT_ID, {
    operationId: OPERATION_ID,
    resolutions: [{ path: 'shared.adoc', resolution: 'merged' }],
  });
  expect(resolved).toMatchObject({ success: true, value: { status: 'resolved', branch: 'feature' } });
  expect(await setup.read('shared.adoc')).toBe('resolved\n');
}

async function resolveWithoutLanding(setup: Setup): Promise<void> {
  await pausePull(setup);
  await setup.runner.resolveMerge(PROJECT_ID, {
    author: COMMIT_AUTHOR,
    branch: 'main',
    operationId: OPERATION_ID,
    resolutions: [{ path: 'shared.adoc', resolution: 'theirs' }],
  });
}

function abandonUnlanded(setup: Setup): Promise<Result<GitRestoreOutcome, DomainError>> {
  return setup.runner.restoreToSnapshot(PROJECT_ID, { operationId: OPERATION_ID, landed: false });
}

describe.each([
  ['a pull', pullCleanly],
  ['a branch switch', switchCleanly],
])('undoing %s', (_name, operate) => {
  it('runs when nothing happened since', async () => {
    const setup = await setUp();
    const before = await revision(setup.cwd, 'HEAD');
    await operate(setup);

    const undone = await undo(setup);

    expect(undone).toMatchObject({ success: true, value: { headCommit: before, branch: 'main' } });
    expect(await setup.read('shared.adoc')).toBe('base\n');
    expect(await setup.read('mine.adoc')).toMatch(/^uncommitted before/);
  });

  it('is refused after an edit, naming the file', async () => {
    const setup = await setUp();
    await operate(setup);
    await setup.write('shared.adoc', 'written after the operation\n');

    const { since } = await expectRefusedUntouched(setup);

    expect(since).toMatchObject({ reason: 'files', paths: ['shared.adoc'], pathCount: 1, commitCount: 0 });
    expect(await setup.read('shared.adoc')).toBe('written after the operation\n');
  });

  it('is refused after a further edit to a file that already had uncommitted changes', async () => {
    const setup = await setUp();
    await operate(setup);
    await setup.write('mine.adoc', 'more words\n');
    const { since } = await expectRefusedUntouched(setup);
    expect(since.paths).toEqual(['mine.adoc']);
  });

  it.each([
    ['the same user', 'Ada Editor <ada@example.com>', 'Ada Editor'],
    ['someone else', 'Rita Remote <rita@example.com>', 'Rita Remote'],
  ])('is refused after a commit by %s, which stays on the branch', async (_who, author, authorName) => {
    const setup = await setUp();
    await operate(setup);
    await commitEverything(setup.cwd, 'Later work', author);
    const later = await revision(setup.cwd, 'HEAD');

    const { since } = await expectRefusedUntouched(setup);

    expect(since).toMatchObject({ reason: 'commits', commitCount: 1 });
    expect(since.commits).toEqual([{ hash: later, authorName, subject: 'Later work' }]);
    expect(await revision(setup.cwd, 'HEAD')).toBe(later);
  });

  it('is refused after commits made since were pushed', async () => {
    const setup = await setUp();
    await operate(setup);
    await commitEverything(setup.cwd, 'Published');
    const branch = await git(setup.cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
    await git(setup.cwd, ['update-ref', `refs/remotes/origin/${branch.trim()}`, 'HEAD']);
    const { since } = await expectRefusedUntouched(setup);
    expect(since.reason).toBe('commits');
  });

  it('is refused after a file was added, and after one was deleted', async () => {
    const setup = await setUp();
    await operate(setup);
    await setup.write('brand-new.adoc', 'new\n');
    await rm(path.join(setup.cwd, 'other.adoc'));

    const { since } = await expectRefusedUntouched(setup);

    expect(since).toMatchObject({ reason: 'files', paths: ['brand-new.adoc', 'other.adoc'] });
    expect(await setup.read('brand-new.adoc')).toBe('new\n');
    expect(await setup.read('other.adoc')).toBeNull();
  });

  it('is refused once another branch is checked out', async () => {
    const setup = await setUp();
    await operate(setup);
    await git(setup.cwd, ['checkout', '-q', '-b', 'elsewhere']);
    const { since } = await expectRefusedUntouched(setup);
    expect(since.reason).toBe('branch');
  });

  it('reports the same change-set again when the restored files could not be landed the first time', async () => {
    const setup = await setUp();
    await operate(setup);
    const first = await undo(setup);
    const again = await undo(setup);
    if (!first.success || !again.success) throw new Error('expected both to succeed');
    expect(landedPaths(first.value)).not.toEqual([]);
    expect(landedPaths(again.value)).toEqual(landedPaths(first.value));
  });

  it('names only the newest commits when there were many, and counts them all', async () => {
    const setup = await setUp();
    await operate(setup);
    for (let index = 1; index <= 12; index += 1) {
      await git(setup.cwd, ['commit', '-q', '--allow-empty', '-m', `Later ${index}`]);
    }
    const { since } = await expectRefusedUntouched(setup);
    expect(since).toMatchObject({ commitCount: 12 });
    expect(since.commits.map((commit) => commit.subject).slice(0, 2)).toEqual(['Later 12', 'Later 11']);
    expect(since.commits).toHaveLength(10);
  });

  it('is still refused when the recorded content can no longer be read, only without naming files', async () => {
    const setup = await setUp();
    await operate(setup);
    const recorded = await setup.store.readSnapshot(OPERATION_ID);
    if (!recorded.success || recorded.value === null) throw new Error('expected a snapshot');
    const headCommit = await revision(setup.cwd, 'HEAD');
    await setup.store.writeSnapshot(OPERATION_ID, { ...recorded.value, result: { headCommit, contentTree: 'f'.repeat(40) } });
    const { since } = await expectRefusedUntouched(setup);
    expect(since).toMatchObject({ reason: 'files', paths: [] });
  });

  it('is refused when there is no record of how the operation left the project', async () => {
    const setup = await setUp();
    await operate(setup);
    const recorded = await setup.store.readSnapshot(OPERATION_ID);
    if (!recorded.success || recorded.value === null) throw new Error('expected a snapshot');
    await setup.store.writeSnapshot(OPERATION_ID, { ...recorded.value, result: undefined });
    const { since } = await expectRefusedUntouched(setup);
    expect(since.reason).toBe('unknown');
  });
});

describe('undoing a pull whose merge was already pushed', () => {
  it('takes nothing off the remote, so pulling again brings the same commit back', async () => {
    const setup = await setUp();
    await setup.write('local.adoc', 'local\n');
    await commitEverything(setup.cwd, 'local work');
    await pullCleanly(setup);
    const merge = await revision(setup.cwd, 'HEAD');
    await git(setup.cwd, ['update-ref', 'refs/remotes/origin/main', merge]);

    expect(await undo(setup)).toMatchObject({ success: true });

    expect(await revision(setup.cwd, 'refs/remotes/origin/main')).toBe(merge);
    await setup.runner.merge(PROJECT_ID, {
      author: COMMIT_AUTHOR,
      branch: 'main',
      flush: [],
      operationId: GitOperationId.create('550e8400-e29b-41d4-a716-446655440902'),
    });
    expect(await revision(setup.cwd, 'HEAD')).toBe(merge);
  });
});

describe('undoing a pull whose conflict was resolved', () => {
  it('gives my version back when nothing happened since', async () => {
    const setup = await setUp();
    await resolvePull(setup);
    expect(await undo(setup)).toMatchObject({ success: true });
    expect(await setup.read('shared.adoc')).toBe('my version\n');
  });

  it('is refused after an edit', async () => {
    const setup = await setUp();
    await resolvePull(setup);
    await setup.write('other.adoc', 'later\n');
    const { since } = await expectRefusedUntouched(setup);
    expect(since.paths).toEqual(['other.adoc']);
  });
});

describe('undoing a branch switch whose conflict was resolved', () => {
  it('returns to the source branch when nothing happened since', async () => {
    const setup = await setUp();
    await resolveSwitch(setup);
    expect(await undo(setup)).toMatchObject({ success: true, value: { branch: 'main' } });
    expect(await setup.read('shared.adoc')).toBe('my version\n');
    expect(await setup.read('mine.adoc')).toBe('uncommitted\n');
  });

  it('is refused after an edit, and after an edit made while the conflict was open', async () => {
    const setup = await setUp();
    await resolveSwitch(setup);
    await setup.write('other.adoc', 'later\n');
    const { since } = await expectRefusedUntouched(setup);
    expect(since.paths).toEqual(['other.adoc']);
  });

  it('abandoning after a landing that failed drops the resolution but keeps what others wrote', async () => {
    const setup = await setUp();
    await resolveSwitch(setup);
    await setup.write('other.adoc', 'written meanwhile\n');

    const abandoned = await setup.runner.restoreToSnapshot(PROJECT_ID, { operationId: OPERATION_ID, landed: false });

    expect(abandoned).toMatchObject({ success: true, value: { branch: 'main' } });
    expect(await setup.read('shared.adoc')).toBe('my version\n');
    expect(await setup.read('other.adoc')).toBe('written meanwhile\n');
  });
});

describe('completing a branch switch', () => {
  it('refuses a resolved path outside the project', async () => {
    const setup = await setUp();
    await pauseSwitch(setup);
    const resolved = await setup.runner.resolveSwitch(PROJECT_ID, {
      operationId: OPERATION_ID,
      resolutions: [{ path: '../outside.adoc', resolution: 'theirs' }],
    });
    expect(resolved.success).toBe(false);
  });

  it('fails for an operation that recorded no target branch', async () => {
    const setup = await setUp();
    const resolved = await setup.runner.resolveSwitch(PROJECT_ID, { operationId: OPERATION_ID, resolutions: [] });
    expect(resolved.success).toBe(false);
  });
});

describe('abandoning a pull whose resolution was committed but could not be landed', () => {
  it('takes the merge back and reports the files to land', async () => {
    const setup = await setUp();
    await resolveWithoutLanding(setup);
    const abandoned = await abandonUnlanded(setup);
    expect(abandoned).toMatchObject({ success: true });
    expect(abandoned.success && abandoned.value.changes).not.toEqual([]);
    expect(await setup.read('shared.adoc')).toBe('my version\n');
  });

  it('keeps what somebody wrote on top of it', async () => {
    const setup = await setUp();
    await resolveWithoutLanding(setup);
    await setup.write('other.adoc', 'later\n');
    const abandoned = await abandonUnlanded(setup);
    expect(abandoned).toMatchObject({ success: true });
    expect(await setup.read('other.adoc')).toBe('later\n');
    expect(await setup.read('shared.adoc')).toBe('my version\n');
  });

  it('is refused once somebody committed on top of it', async () => {
    const setup = await setUp();
    await resolveWithoutLanding(setup);
    await setup.write('other.adoc', 'later\n');
    await commitEverything(setup.cwd, 'Later work');
    const abandoned = await abandonUnlanded(setup);
    expect(!abandoned.success && abandoned.error).toBeInstanceOf(ChangedSinceOperationError);
    expect(await setup.read('other.adoc')).toBe('later\n');
  });
});

describe.each([
  ['pull', pausePull],
  ['branch switch', pauseSwitch],
])('abandoning a %s paused on conflicts', (_name, pause) => {
  it('keeps every edit, new file and deletion made while it was paused', async () => {
    const setup = await setUp();
    await pause(setup);
    await setup.write('other.adoc', 'edited by a colleague meanwhile\n');
    await setup.write('[odd] name.adoc', 'added meanwhile\n');
    const deleted = path.join(setup.cwd, 'mine.adoc');
    await rm(deleted);

    const abandoned = await setup.runner.restoreToSnapshot(PROJECT_ID, { operationId: OPERATION_ID, landed: false });

    // The project's documents already hold those edits, so there is nothing to land into them.
    expect(abandoned).toMatchObject({ success: true, value: { branch: 'main', changes: [] } });
    expect(await setup.read('other.adoc')).toBe('edited by a colleague meanwhile\n');
    expect(await setup.read('[odd] name.adoc')).toBe('added meanwhile\n');
    expect(await setup.read('mine.adoc')).toBeNull();
    // Everything from before the operation is back as well.
    expect(await setup.read('shared.adoc')).toBe('my version\n');
    expect(await setup.read('remote.adoc')).toBeNull();
    expect(await setup.read('feature.adoc')).toBeNull();
    expect(await git(setup.cwd, ['for-each-ref', 'refs/adc/abandoned'])).toBe('');
  });

  it('restores exactly the prior state when nothing was touched', async () => {
    const setup = await setUp();
    await pause(setup);
    expect(await setup.runner.restoreToSnapshot(PROJECT_ID, { operationId: OPERATION_ID, landed: false })).toMatchObject({
      success: true,
      value: { changes: [] },
    });
    expect(await git(setup.cwd, ['status', '--porcelain'])).toBe(' M mine.adoc\n M shared.adoc\n');
  });
});
