import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { GitOperationId, ProjectId } from '@asciidocollab/domain';
import { RealGitCommandRunner } from '../../src/git/git-command-runner.js';
import { FilesystemConflictStageStore } from '../../src/git/filesystem-conflict-stage-store.js';
import { recoverInterruptedGitState } from '../../src/git/working-tree.js';
import { commitAll, createTemporaryStorageRootWithProject } from '../helpers/temporary-git-repo.js';
import { createTestTemporaryDirectory } from '../helpers/temporary-directory.js';
import { COMMIT_AUTHOR } from '../helpers/commit-author.js';

// The project working tree IS the live content store: a collaborative write-back of a document
// nobody has open any more lands there as an uncommitted modification, and a file created in the
// editor lands there as an untracked file. Before a pull or branch switch only the OPEN documents
// are flushed from Yjs, so these tests reproduce exactly what the worker does for a queued job — the
// per-job recovery step, then the runner's merge/checkout with an empty flush — and prove that such
// work is neither destroyed nor left unpinned.

const execFile = promisify(execFileCallback);

const OPERATION_ID = GitOperationId.create('550e8400-e29b-41d4-a716-446655440700');
const BACKUP_REFERENCE = `refs/adc/undo/${OPERATION_ID.value}`;

const CLOSED_EDIT = 'edited after its editor closed, never committed\n';
const NEW_FILE = 'created in the editor, never committed\n';

async function git(cwd: string, arguments_: string[]): Promise<string> {
  const { stdout } = await execFile('git', arguments_, { cwd });
  return stdout;
}

/** Runs plain `git` and returns its output without the trailing newline. */
async function gitTrimmed(cwd: string, arguments_: string[]): Promise<string> {
  const output = await git(cwd, arguments_);
  return output.trim();
}

async function createTemporaryConflictStageStore(): Promise<FilesystemConflictStageStore> {
  const root = await createTestTemporaryDirectory('git-worker-test-conflict-store-');
  return new FilesystemConflictStageStore(root);
}

/** Writes the two kinds of uncommitted work an empty flush never carries. */
async function leaveUncommittedWork(cwd: string, closedFile: string): Promise<void> {
  await writeFile(path.join(cwd, closedFile), CLOSED_EDIT);
  await writeFile(path.join(cwd, 'new-chapter.adoc'), NEW_FILE);
}

/** Reads `file` as recorded in the commit the operation's backup ref pins. */
async function readPinned(cwd: string, file: string): Promise<string> {
  return git(cwd, ['show', `${BACKUP_REFERENCE}:${file}`]);
}

/**
 * A project on `main` with `closed.adoc` and `shared.adoc`, plus a remote-tracking
 * `refs/remotes/origin/main` one commit ahead that adds `remote.adoc` and — when `remoteTouchesShared`
 * — rewrites `shared.adoc`.
 */
async function setupPull(
  projectId: string,
  remoteTouchesShared: boolean,
): Promise<{ storageRoot: string; cwd: string }> {
  const storageRoot = await createTemporaryStorageRootWithProject(projectId);
  const cwd = path.join(storageRoot, projectId);
  await writeFile(path.join(cwd, 'closed.adoc'), 'committed\n');
  await writeFile(path.join(cwd, 'shared.adoc'), 'base\n');
  await commitAll(cwd, 'base');

  await git(cwd, ['checkout', '-q', '-b', 'incoming']);
  await writeFile(path.join(cwd, 'remote.adoc'), 'remote\n');
  if (remoteTouchesShared) await writeFile(path.join(cwd, 'shared.adoc'), 'remote rewrite\n');
  await commitAll(cwd, 'remote work');
  const remoteTip = await gitTrimmed(cwd, ['rev-parse', 'HEAD']);
  await git(cwd, ['update-ref', 'refs/remotes/origin/main', remoteTip]);
  await git(cwd, ['checkout', '-q', 'main']);
  await git(cwd, ['branch', '-q', '-D', 'incoming']);
  return { storageRoot, cwd };
}

/**
 * A project on `main` with `closed.adoc` and `shared.adoc`, plus a local `feature` branch that adds
 * `feature.adoc` and — when `featureTouchesShared` — rewrites `shared.adoc`.
 */
async function setupSwitch(
  projectId: string,
  featureTouchesShared: boolean,
): Promise<{ storageRoot: string; cwd: string }> {
  const storageRoot = await createTemporaryStorageRootWithProject(projectId);
  const cwd = path.join(storageRoot, projectId);
  await writeFile(path.join(cwd, 'closed.adoc'), 'committed\n');
  await writeFile(path.join(cwd, 'shared.adoc'), 'base\n');
  await commitAll(cwd, 'base');

  await git(cwd, ['checkout', '-q', '-b', 'feature']);
  await writeFile(path.join(cwd, 'feature.adoc'), 'feature\n');
  if (featureTouchesShared) await writeFile(path.join(cwd, 'shared.adoc'), 'feature rewrite\n');
  await commitAll(cwd, 'feature work');
  await git(cwd, ['checkout', '-q', 'main']);
  return { storageRoot, cwd };
}

describe('a queued PULL with uncommitted work outside the open documents', () => {
  it('keeps the work in the tree and pins it under the backup ref when the pull lands cleanly', async () => {
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440701');
    const { storageRoot, cwd } = await setupPull(projectId.value, false);
    await leaveUncommittedWork(cwd, 'closed.adoc');
    const runner = new RealGitCommandRunner(storageRoot, [], undefined, await createTemporaryConflictStageStore());

    await recoverInterruptedGitState(cwd);
    const result = await runner.merge(projectId, { author: COMMIT_AUTHOR, branch: 'main', flush: [], operationId: OPERATION_ID });

    expect(result).toMatchObject({ success: true, value: { status: 'merged' } });
    await expect(readFile(path.join(cwd, 'closed.adoc'), 'utf8')).resolves.toBe(CLOSED_EDIT);
    await expect(readFile(path.join(cwd, 'new-chapter.adoc'), 'utf8')).resolves.toBe(NEW_FILE);
    await expect(readFile(path.join(cwd, 'remote.adoc'), 'utf8')).resolves.toBe('remote\n');
    expect(await readPinned(cwd, 'closed.adoc')).toBe(CLOSED_EDIT);
    expect(await readPinned(cwd, 'new-chapter.adoc')).toBe(NEW_FILE);
  });

  it('reports a conflict, rather than failing, when the remote rewrote the file the closed edit touched', async () => {
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440702');
    const { storageRoot, cwd } = await setupPull(projectId.value, true);
    await leaveUncommittedWork(cwd, 'shared.adoc');
    const runner = new RealGitCommandRunner(storageRoot, [], undefined, await createTemporaryConflictStageStore());

    await recoverInterruptedGitState(cwd);
    const result = await runner.merge(projectId, { author: COMMIT_AUTHOR, branch: 'main', flush: [], operationId: OPERATION_ID });

    expect(result.success).toBe(true);
    if (!result.success || result.value.status !== 'conflicted') throw new Error('expected a conflicted pull');
    expect(result.value.conflicts.map((conflict) => conflict.path)).toEqual(['shared.adoc']);
    // The aborted merge leaves the project exactly where it was, its work included.
    await expect(readFile(path.join(cwd, 'shared.adoc'), 'utf8')).resolves.toBe(CLOSED_EDIT);
    await expect(readFile(path.join(cwd, 'new-chapter.adoc'), 'utf8')).resolves.toBe(NEW_FILE);
    expect(await readPinned(cwd, 'shared.adoc')).toBe(CLOSED_EDIT);
    expect(await readPinned(cwd, 'new-chapter.adoc')).toBe(NEW_FILE);
  });
});

describe('a queued BRANCH_SWITCH with uncommitted work outside the open documents', () => {
  it('carries the work onto the target branch and pins it under the backup ref', async () => {
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440703');
    const { storageRoot, cwd } = await setupSwitch(projectId.value, false);
    await leaveUncommittedWork(cwd, 'closed.adoc');
    const runner = new RealGitCommandRunner(storageRoot, [], undefined, await createTemporaryConflictStageStore());

    await recoverInterruptedGitState(cwd);
    const result = await runner.checkout(projectId, {
      branch: 'feature',
      flush: [],
      stashLocal: true,
      operationId: OPERATION_ID,
    });

    expect(result).toMatchObject({ success: true, value: { status: 'switched' } });
    expect(await gitTrimmed(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('feature');
    await expect(readFile(path.join(cwd, 'closed.adoc'), 'utf8')).resolves.toBe(CLOSED_EDIT);
    await expect(readFile(path.join(cwd, 'new-chapter.adoc'), 'utf8')).resolves.toBe(NEW_FILE);
    await expect(readFile(path.join(cwd, 'feature.adoc'), 'utf8')).resolves.toBe('feature\n');
    expect(await readPinned(cwd, 'closed.adoc')).toBe(CLOSED_EDIT);
    expect(await readPinned(cwd, 'new-chapter.adoc')).toBe(NEW_FILE);
  });

  it('reports a conflict, rather than failing, when the target branch rewrote the file the closed edit touched, keeping the work recoverable', async () => {
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440704');
    const { storageRoot, cwd } = await setupSwitch(projectId.value, true);
    await leaveUncommittedWork(cwd, 'shared.adoc');
    const runner = new RealGitCommandRunner(storageRoot, [], undefined, await createTemporaryConflictStageStore());

    await recoverInterruptedGitState(cwd);
    const result = await runner.checkout(projectId, {
      branch: 'feature',
      flush: [],
      stashLocal: true,
      operationId: OPERATION_ID,
    });

    expect(result.success).toBe(true);
    if (!result.success || result.value.status !== 'conflicted') throw new Error('expected a conflicted switch');
    expect(result.value.conflicts.map((conflict) => conflict.path)).toEqual(['shared.adoc']);
    expect(await readPinned(cwd, 'shared.adoc')).toBe(CLOSED_EDIT);
    expect(await readPinned(cwd, 'new-chapter.adoc')).toBe(NEW_FILE);
  });
});
