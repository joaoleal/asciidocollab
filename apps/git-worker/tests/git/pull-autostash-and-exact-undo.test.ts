import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { GitOperationId, ProjectId } from '@asciidocollab/domain';
import type { GitMergeFileChange } from '@asciidocollab/domain';
import { RealGitCommandRunner } from '../../src/git/git-command-runner.js';
import { FilesystemConflictStageStore } from '../../src/git/filesystem-conflict-stage-store.js';
import { createTemporaryStorageRootWithProject } from '../helpers/temporary-git-repo.js';
import { createTestTemporaryDirectory } from '../helpers/temporary-directory.js';
import { COMMIT_AUTHOR } from '../helpers/commit-author.js';

// A pull or branch switch must never lose uncommitted work and must be revertible to the EXACT prior
// state. These tests drive real `git` through the runner and compare the working tree before and
// after with `git status --porcelain` (which also captures what was staged) plus every file's bytes.

const execFile = promisify(execFileCallback);

const OPERATION_ID = GitOperationId.create('550e8400-e29b-41d4-a716-446655440800');

/** Setup-only `git`, with signing forced off so a developer's global `commit.gpgsign` cannot interfere. */
async function git(cwd: string, arguments_: string[]): Promise<string> {
  const { stdout } = await execFile('git', ['-c', 'commit.gpgsign=false', ...arguments_], { cwd });
  return stdout;
}

async function commitEverything(cwd: string, message: string): Promise<void> {
  await git(cwd, ['add', '-A']);
  await git(cwd, ['commit', '-q', '-m', message]);
}

async function head(cwd: string): Promise<string> {
  const output = await git(cwd, ['rev-parse', 'HEAD']);
  return output.trim();
}

async function currentBranch(cwd: string): Promise<string> {
  const output = await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
  return output.trim();
}

async function porcelain(cwd: string): Promise<string> {
  return git(cwd, ['status', '--porcelain', '--untracked-files=all']);
}

async function commitSubjects(cwd: string): Promise<string[]> {
  const output = await git(cwd, ['log', '--format=%s']);
  return output.trim().split('\n');
}

const TRACKED_FILES = ['closed.adoc', 'shared.adoc', 'gone.adoc', 'staged.adoc'];
const ALL_CONTENT_FILES = [...TRACKED_FILES, 'new-chapter.adoc', 'remote.adoc', 'feature.adoc'];

/** Every content file's bytes, `null` for an absent one. */
async function contents(cwd: string): Promise<Record<string, string | null>> {
  const entries = await Promise.all(
    ALL_CONTENT_FILES.map(async (file) => [file, await readFile(path.join(cwd, file), 'utf8').catch(() => null)] as const),
  );
  return Object.fromEntries(entries);
}

/** The full observable state a user could tell apart: HEAD, branch, status (incl. staging), bytes. */
async function observableState(cwd: string) {
  return {
    head: await head(cwd),
    branch: await currentBranch(cwd),
    status: await porcelain(cwd),
    contents: await contents(cwd),
  };
}

/**
 * A committed base on `main`, then every shape of uncommitted work a project can hold: an unstaged
 * modification, an unstaged deletion, a new untracked file, and a file with a STAGED change plus a
 * further unstaged change on top of it.
 */
async function createProjectWithUncommittedWork(projectId: string): Promise<{ storageRoot: string; cwd: string }> {
  const storageRoot = await createTemporaryStorageRootWithProject(projectId);
  const cwd = path.join(storageRoot, projectId);
  await writeFile(path.join(cwd, 'closed.adoc'), 'committed\n');
  await writeFile(path.join(cwd, 'shared.adoc'), 'base\n');
  await writeFile(path.join(cwd, 'gone.adoc'), 'about to be deleted\n');
  await writeFile(path.join(cwd, 'staged.adoc'), 'staged base\n');
  await commitEverything(cwd, 'base');
  return { storageRoot, cwd };
}

async function leaveUncommittedWork(cwd: string, sharedEdit?: string): Promise<void> {
  await writeFile(path.join(cwd, 'closed.adoc'), 'edited, never committed\n');
  await rm(path.join(cwd, 'gone.adoc'));
  await writeFile(path.join(cwd, 'new-chapter.adoc'), 'created in the editor\n');
  await writeFile(path.join(cwd, 'staged.adoc'), 'staged change\n');
  await git(cwd, ['add', 'staged.adoc']);
  await writeFile(path.join(cwd, 'staged.adoc'), 'staged change\nand an unstaged one\n');
  if (sharedEdit !== undefined) await writeFile(path.join(cwd, 'shared.adoc'), sharedEdit);
}

/** Points `refs/remotes/origin/main` at a commit one ahead of `main`, built on a throwaway branch. */
async function advanceRemote(cwd: string, edit: (cwd: string) => Promise<void>): Promise<string> {
  // Build the remote commit in a separate worktree so the project's own uncommitted work is untouched.
  const remoteTree = await createTestTemporaryDirectory('git-worker-test-remote-wt-');
  await git(cwd, ['worktree', 'add', '-q', '--detach', remoteTree, 'main']);
  await edit(remoteTree);
  await commitEverything(remoteTree, 'remote work');
  const remoteTip = await head(remoteTree);
  await git(cwd, ['worktree', 'remove', '--force', remoteTree]);
  await git(cwd, ['update-ref', 'refs/remotes/origin/main', remoteTip]);
  return remoteTip;
}

/** Creates a `feature` branch off `main` with `edit` committed on it, leaving the checkout on `main`. */
async function createFeatureBranch(cwd: string, edit: (cwd: string) => Promise<void>): Promise<void> {
  const featureTree = await createTestTemporaryDirectory('git-worker-test-feature-wt-');
  await git(cwd, ['worktree', 'add', '-q', '-b', 'feature', featureTree, 'main']);
  await edit(featureTree);
  await commitEverything(featureTree, 'feature work');
  await git(cwd, ['worktree', 'remove', '--force', featureTree]);
}

async function createRunner(storageRoot: string): Promise<{ runner: RealGitCommandRunner; store: FilesystemConflictStageStore }> {
  const store = new FilesystemConflictStageStore(await createTestTemporaryDirectory('git-worker-test-conflict-store-'));
  return { runner: new RealGitCommandRunner(storageRoot, [], undefined, store), store };
}

function changedPaths(changes: readonly GitMergeFileChange[]): string[] {
  return changes.map((change) => (change.type === 'renamed' ? change.toPath : change.path)).toSorted();
}

function contentOf(changes: readonly GitMergeFileChange[], file: string): string | undefined {
  const change = changes.find((candidate) => candidate.type !== 'renamed' && candidate.type !== 'removed' && candidate.path === file);
  return change && change.type !== 'removed' && change.type !== 'renamed' ? change.content.toString('utf8') : undefined;
}

describe('a pull keeps uncommitted work uncommitted', () => {
  it('lands the remote under the uncommitted work without committing it, and reports only the remote’s files as changed', async () => {
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440801');
    const { storageRoot, cwd } = await createProjectWithUncommittedWork(projectId.value);
    await leaveUncommittedWork(cwd);
    const remoteTip = await advanceRemote(cwd, (tree) => writeFile(path.join(tree, 'remote.adoc'), 'remote\n'));
    const before = await observableState(cwd);
    const { runner } = await createRunner(storageRoot);

    const result = await runner.merge(projectId, { author: COMMIT_AUTHOR, branch: 'main', flush: [], operationId: OPERATION_ID });

    expect(result.success).toBe(true);
    if (!result.success || result.value.status !== 'merged') throw new Error('expected a clean pull');
    // No service commit: the branch fast-forwarded to the remote and nothing else was committed.
    expect(await head(cwd)).toBe(remoteTip);
    expect(result.value.headCommit).toBe(remoteTip);
    expect(await commitSubjects(cwd)).toEqual(['remote work', 'base']);
    // The uncommitted work is still uncommitted, exactly as it was — staging included.
    expect(await porcelain(cwd)).toBe(before.status);
    expect(await contents(cwd)).toEqual({ ...before.contents, 'remote.adoc': 'remote\n' });
    // Only the remote's contribution is landed; the user's own files are not echoed back as changes.
    expect(changedPaths(result.value.changes)).toEqual(['remote.adoc']);
  });

  it('records a merge commit, but never a commit of the uncommitted work, when the branch has diverged', async () => {
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440802');
    const { storageRoot, cwd } = await createProjectWithUncommittedWork(projectId.value);
    await advanceRemote(cwd, (tree) => writeFile(path.join(tree, 'remote.adoc'), 'remote\n'));
    await writeFile(path.join(cwd, 'local-only.adoc'), 'committed locally\n');
    await commitEverything(cwd, 'local work');
    await leaveUncommittedWork(cwd);
    const before = await observableState(cwd);
    const { runner } = await createRunner(storageRoot);

    const result = await runner.merge(projectId, { author: COMMIT_AUTHOR, branch: 'main', flush: [], operationId: OPERATION_ID });

    expect(result).toMatchObject({ success: true, value: { status: 'merged' } });
    const subjects = await commitSubjects(cwd);
    expect(subjects[0]).toMatch(/^Merge /);
    const people = await git(cwd, ['log', '-1', '--format=%an <%ae>|%cn <%ce>']);
    expect(people.trim()).toBe('Ada Editor <ada@example.com>|Ada Editor <ada@example.com>');
    expect(subjects).not.toContain('Flush live edits before pull');
    // The merge commit's tree holds none of the uncommitted work.
    const mergedTree = await git(cwd, ['ls-tree', '--name-only', 'HEAD']);
    expect(mergedTree).not.toContain('new-chapter.adoc');
    expect(await git(cwd, ['show', 'HEAD:closed.adoc'])).toBe('committed\n');
    expect(await porcelain(cwd)).toBe(before.status);
  });

  it('carries a live (flushed) document edit across as an uncommitted change', async () => {
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440803');
    const { storageRoot, cwd } = await createProjectWithUncommittedWork(projectId.value);
    await advanceRemote(cwd, (tree) => writeFile(path.join(tree, 'remote.adoc'), 'remote\n'));
    const { runner } = await createRunner(storageRoot);

    const result = await runner.merge(projectId, {
      author: COMMIT_AUTHOR,
      branch: 'main',
      flush: [{ path: 'shared.adoc', content: 'typed live, not yet written back\n' }],
      operationId: OPERATION_ID,
    });

    expect(result).toMatchObject({ success: true, value: { status: 'merged' } });
    expect(await commitSubjects(cwd)).toEqual(['remote work', 'base']);
    expect(await readFile(path.join(cwd, 'shared.adoc'), 'utf8')).toBe('typed live, not yet written back\n');
    expect(await porcelain(cwd)).toBe(' M shared.adoc\n');
  });
});

describe('a pull re-run after its worker died with the work shelved', () => {
  it('puts the shelved work back before starting again, instead of overwriting its only handle', async () => {
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440830');
    const { storageRoot, cwd } = await createProjectWithUncommittedWork(projectId.value);
    await leaveUncommittedWork(cwd);
    const remoteTip = await advanceRemote(cwd, (tree) => writeFile(path.join(tree, 'remote.adoc'), 'remote\n'));
    const before = await observableState(cwd);
    // Reproduce what the first attempt had done when it died: the work shelved into a stash-shaped
    // commit pinned under the operation's backup ref, and the tree reset clean.
    const indexOutput = await git(cwd, ['write-tree']);
    await git(cwd, ['add', '-A']);
    const treeOutput = await git(cwd, ['write-tree']);
    const indexCommitOutput = await git(cwd, [
      'commit-tree', '-p', before.head, '-m', 'Staged changes before a pull or branch switch', indexOutput.trim(),
    ]);
    const workCommitOutput = await git(cwd, [
      'commit-tree', '-p', before.head, '-p', indexCommitOutput.trim(),
      '-m', 'Uncommitted work before a pull or branch switch', treeOutput.trim(),
    ]);
    const workCommit = workCommitOutput.trim();
    await git(cwd, ['update-ref', `refs/adc/undo/${OPERATION_ID.value}`, workCommit]);
    await git(cwd, ['reset', '-q', '--hard']);
    const { runner } = await createRunner(storageRoot);

    const result = await runner.merge(projectId, { author: COMMIT_AUTHOR, branch: 'main', flush: [], operationId: OPERATION_ID });

    expect(result).toMatchObject({ success: true, value: { status: 'merged' } });
    expect(await head(cwd)).toBe(remoteTip);
    expect(await porcelain(cwd)).toBe(before.status);
    expect(await contents(cwd)).toEqual({ ...before.contents, 'remote.adoc': 'remote\n' });
  });
});

describe('undoing a clean pull or branch switch restores the exact prior state', () => {
  it('gives the uncommitted edits, deletions, untracked files and staging back after a clean pull', async () => {
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440804');
    const { storageRoot, cwd } = await createProjectWithUncommittedWork(projectId.value);
    await leaveUncommittedWork(cwd);
    await advanceRemote(cwd, (tree) => writeFile(path.join(tree, 'remote.adoc'), 'remote\n'));
    const before = await observableState(cwd);
    const { runner } = await createRunner(storageRoot);
    const pulled = await runner.merge(projectId, { author: COMMIT_AUTHOR, branch: 'main', flush: [], operationId: OPERATION_ID });
    expect(pulled).toMatchObject({ success: true, value: { status: 'merged' } });

    const restored = await runner.restoreToSnapshot(projectId, { operationId: OPERATION_ID });

    expect(restored.success).toBe(true);
    if (!restored.success) throw new Error('expected the undo to succeed');
    expect(await observableState(cwd)).toEqual(before);
    expect(restored.value).toMatchObject({ headCommit: before.head, branch: 'main' });
    // The reconciler is told exactly what moved: the remote's file goes away again.
    expect(restored.value.changes).toEqual([{ type: 'removed', path: 'remote.adoc', base: Buffer.from('remote\n') }]);
  });

  it('gives the uncommitted work back after a clean switch, on the source branch, without false additions', async () => {
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440805');
    const { storageRoot, cwd } = await createProjectWithUncommittedWork(projectId.value);
    await createFeatureBranch(cwd, (tree) => writeFile(path.join(tree, 'feature.adoc'), 'feature\n'));
    await leaveUncommittedWork(cwd);
    const before = await observableState(cwd);
    const { runner } = await createRunner(storageRoot);

    const switched = await runner.checkout(projectId, { branch: 'feature', flush: [], stashLocal: true, operationId: OPERATION_ID });

    expect(switched.success).toBe(true);
    if (!switched.success || switched.value.status !== 'switched') throw new Error('expected a clean switch');
    expect(await currentBranch(cwd)).toBe('feature');
    // The carried work is still the user's own uncommitted work on the target branch.
    expect(await porcelain(cwd)).toBe(before.status);
    // Only the branch's own content arrives — the carried untracked file is NOT reported as added,
    // which is what made the reconciler raise false "added path occupied" warnings.
    expect(changedPaths(switched.value.changes)).toEqual(['feature.adoc']);

    const restored = await runner.restoreToSnapshot(projectId, { operationId: OPERATION_ID });

    expect(restored.success).toBe(true);
    if (!restored.success) throw new Error('expected the undo to succeed');
    expect(await observableState(cwd)).toEqual(before);
    expect(restored.value).toMatchObject({ headCommit: before.head, branch: 'main' });
    expect(restored.value.changes).toEqual([{ type: 'removed', path: 'feature.adoc', base: Buffer.from('feature\n') }]);
  });

  it('lands the carried edit merged with the branch’s change when both touched the same file', async () => {
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440806');
    const { storageRoot, cwd } = await createProjectWithUncommittedWork(projectId.value);
    await writeFile(path.join(cwd, 'shared.adoc'), 'line one\nline two\nline three\nline four\n');
    await commitEverything(cwd, 'longer shared');
    await createFeatureBranch(cwd, (tree) =>
      writeFile(path.join(tree, 'shared.adoc'), 'line one\nline two\nline three\nline four (feature)\n'),
    );
    await writeFile(path.join(cwd, 'shared.adoc'), 'line one (mine)\nline two\nline three\nline four\n');
    const { runner } = await createRunner(storageRoot);

    const switched = await runner.checkout(projectId, { branch: 'feature', flush: [], stashLocal: true, operationId: OPERATION_ID });

    expect(switched.success).toBe(true);
    if (!switched.success || switched.value.status !== 'switched') throw new Error('expected a clean switch');
    expect(changedPaths(switched.value.changes)).toEqual(['shared.adoc']);
    expect(contentOf(switched.value.changes, 'shared.adoc')).toBe('line one (mine)\nline two\nline three\nline four (feature)\n');
    expect(await porcelain(cwd)).toBe(' M shared.adoc\n');
  });
});

describe('a pull whose remote overlaps the uncommitted work', () => {
  const MINE = 'my uncommitted rewrite\n';
  const THEIRS = 'the remote rewrite\n';

  async function setup(suffix: string) {
    const projectId = ProjectId.create(`550e8400-e29b-41d4-a716-4466554408${suffix}`);
    const { storageRoot, cwd } = await createProjectWithUncommittedWork(projectId.value);
    await leaveUncommittedWork(cwd, MINE);
    const remoteTip = await advanceRemote(cwd, async (tree) => {
      await writeFile(path.join(tree, 'shared.adoc'), THEIRS);
      await writeFile(path.join(tree, 'remote.adoc'), 'remote\n');
    });
    const before = await observableState(cwd);
    const { runner, store } = await createRunner(storageRoot);
    const pulled = await runner.merge(projectId, { author: COMMIT_AUTHOR, branch: 'main', flush: [], operationId: OPERATION_ID });
    return { projectId, cwd, runner, store, before, pulled, remoteTip };
  }

  it('reports a conflict with "yours" as the uncommitted version, leaving the project exactly as it was', async () => {
    const { cwd, store, before, pulled } = await setup('10');

    expect(pulled.success).toBe(true);
    if (!pulled.success || pulled.value.status !== 'conflicted') throw new Error('expected a conflicted pull');
    expect(pulled.value.conflicts).toEqual([{ path: 'shared.adoc', isBinary: false }]);
    const stages = await store.readStages(OPERATION_ID, 'shared.adoc');
    expect(stages).toMatchObject({ success: true, value: { base: Buffer.from('base\n'), ours: Buffer.from(MINE), theirs: Buffer.from(THEIRS) } });
    expect(await observableState(cwd)).toEqual(before);
    expect(await commitSubjects(cwd)).toEqual(['base']);
  });

  it('aborts back to the exact prior state, landing nothing', async () => {
    const { projectId, cwd, runner, before } = await setup('11');

    const restored = await runner.restoreToSnapshot(projectId, { operationId: OPERATION_ID, landed: false });

    expect(restored.success).toBe(true);
    if (!restored.success) throw new Error('expected the abort to succeed');
    expect(await observableState(cwd)).toEqual(before);
    expect(restored.value.changes).toEqual([]);
  });

  it('resolves keeping my version: the remote is merged, my version stays uncommitted on top of it', async () => {
    const { projectId, cwd, runner, before, remoteTip } = await setup('12');

    const resolved = await runner.resolveMerge(projectId, {
      author: COMMIT_AUTHOR,
      branch: 'main',
      operationId: OPERATION_ID,
      resolutions: [{ path: 'shared.adoc', resolution: 'ours' }],
    });

    expect(resolved.success).toBe(true);
    if (!resolved.success || resolved.value.status !== 'resolved') throw new Error('expected the resolve to succeed');
    expect(await head(cwd)).toBe(remoteTip);
    expect(await commitSubjects(cwd)).toEqual(['remote work', 'base']);
    expect(await readFile(path.join(cwd, 'shared.adoc'), 'utf8')).toBe(MINE);
    // Every other piece of uncommitted work is untouched, and nothing became committed.
    expect(await porcelain(cwd)).toBe(before.status);
    expect(changedPaths(resolved.value.changes)).toEqual(['remote.adoc']);
  });

  it('resolves taking the remote version: the file matches the merged branch again', async () => {
    const { projectId, cwd, runner, before } = await setup('13');

    const resolved = await runner.resolveMerge(projectId, {
      author: COMMIT_AUTHOR,
      branch: 'main',
      operationId: OPERATION_ID,
      resolutions: [{ path: 'shared.adoc', resolution: 'theirs' }],
    });

    expect(resolved).toMatchObject({ success: true, value: { status: 'resolved' } });
    if (!resolved.success || resolved.value.status !== 'resolved') throw new Error('expected the resolve to succeed');
    expect(await readFile(path.join(cwd, 'shared.adoc'), 'utf8')).toBe(THEIRS);
    expect(await porcelain(cwd)).toBe(before.status.replace(' M shared.adoc\n', ''));
    expect(contentOf(resolved.value.changes, 'shared.adoc')).toBe(THEIRS);
  });

  it('resolves with hand-merged bytes, leaving them as an uncommitted change and landing them', async () => {
    const { projectId, cwd, runner, store, remoteTip } = await setup('14');
    const merged = 'the remote rewrite\nplus my addition\n';
    await store.writeMerged(OPERATION_ID, 'shared.adoc', Buffer.from(merged));

    const resolved = await runner.resolveMerge(projectId, {
      author: COMMIT_AUTHOR,
      branch: 'main',
      operationId: OPERATION_ID,
      resolutions: [{ path: 'shared.adoc', resolution: 'merged' }],
    });

    expect(resolved.success).toBe(true);
    if (!resolved.success || resolved.value.status !== 'resolved') throw new Error('expected the resolve to succeed');
    expect(await head(cwd)).toBe(remoteTip);
    expect(await readFile(path.join(cwd, 'shared.adoc'), 'utf8')).toBe(merged);
    expect(await git(cwd, ['diff', '--name-only', 'HEAD', '--', 'shared.adoc'])).toBe('shared.adoc\n');
    expect(contentOf(resolved.value.changes, 'shared.adoc')).toBe(merged);
  });

  it('reports stillConflicted, leaving the project exactly as it was, when a conflict the user was shown has no resolution', async () => {
    const { projectId, cwd, runner, before } = await setup('16');

    const resolved = await runner.resolveMerge(projectId, { author: COMMIT_AUTHOR, branch: 'main', operationId: OPERATION_ID, resolutions: [] });

    expect(resolved).toEqual({
      success: true,
      value: { status: 'stillConflicted', conflicts: [{ path: 'shared.adoc', isBinary: false }] },
    });
    expect(await observableState(cwd)).toEqual(before);
  });

  it('keeps edits made while the conflict awaited resolution', async () => {
    const { projectId, cwd, runner } = await setup('15');
    await writeFile(path.join(cwd, 'closed.adoc'), 'edited again while the conflict waited\n');

    const resolved = await runner.resolveMerge(projectId, {
      author: COMMIT_AUTHOR,
      branch: 'main',
      operationId: OPERATION_ID,
      resolutions: [{ path: 'shared.adoc', resolution: 'ours' }],
    });

    expect(resolved).toMatchObject({ success: true, value: { status: 'resolved' } });
    expect(await readFile(path.join(cwd, 'closed.adoc'), 'utf8')).toBe('edited again while the conflict waited\n');
  });
});

describe('aborting a conflicted branch switch', () => {
  it('returns to the source branch with the uncommitted work exactly as it was, landing nothing', async () => {
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440820');
    const { storageRoot, cwd } = await createProjectWithUncommittedWork(projectId.value);
    await createFeatureBranch(cwd, (tree) => writeFile(path.join(tree, 'shared.adoc'), 'feature rewrite\n'));
    await leaveUncommittedWork(cwd, 'my rewrite\n');
    const before = await observableState(cwd);
    const { runner } = await createRunner(storageRoot);
    const switched = await runner.checkout(projectId, { branch: 'feature', flush: [], stashLocal: true, operationId: OPERATION_ID });
    expect(switched).toMatchObject({ success: true, value: { status: 'conflicted' } });

    const restored = await runner.restoreToSnapshot(projectId, { operationId: OPERATION_ID, landed: false });

    expect(restored.success).toBe(true);
    if (!restored.success) throw new Error('expected the abort to succeed');
    expect(await observableState(cwd)).toEqual(before);
    expect(restored.value.branch).toBe('main');
    // The project never received the switch, so nothing moves for the reconciler.
    expect(restored.value.changes).toEqual([]);
  });
});
