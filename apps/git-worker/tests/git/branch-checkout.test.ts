import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { GitCommandFailedError, GitOperationId, ProjectId } from '@asciidocollab/domain';
import { RealGitCommandRunner } from '../../src/git/git-command-runner.js';
import { FilesystemConflictStageStore } from '../../src/git/filesystem-conflict-stage-store.js';
import { commitAll, createTemporaryStorageRootWithProject } from '../helpers/temporary-git-repo.js';
import { FailingConflictStageStore } from '../helpers/failing-conflict-stage-store.js';
import { createTestTemporaryDirectory } from '../helpers/temporary-directory.js';

const execFile = promisify(execFileCallback);

/** A fixed operation id every checkout call in this file is keyed by. */
const OPERATION_ID = GitOperationId.create('550e8400-e29b-41d4-a716-446655440099');

/**
 * Creates a `FilesystemConflictStageStore` rooted at a fresh temp directory — deliberately NOT
 * under the project's `storageRoot`/working tree, mirroring the composition root's invariant that
 * the store must live outside every working tree.
 */
async function createTemporaryConflictStageStore(): Promise<FilesystemConflictStageStore> {
  const root = await createTestTemporaryDirectory('git-worker-test-conflict-store-');
  return new FilesystemConflictStageStore(root);
}

/** Reads the working tree's currently checked-out branch name (test setup helper). */
async function currentBranch(cwd: string): Promise<string> {
  const { stdout } = await execFile('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd });
  return stdout.trim();
}

/** Reads the tip commit of the given ref (test setup helper). */
async function readReference(cwd: string, reference: string): Promise<string> {
  const { stdout } = await execFile('git', ['rev-parse', reference], { cwd });
  return stdout.trim();
}

/**
 * Creates a project working tree on `main` with a caller-supplied base commit — the shared starting
 * point for the LOCAL branch/checkout integration tests (setup uses plain `git`, not the code under
 * test).
 */
async function setupProjectOnMain(
  projectId: string,
  seed: (cwd: string) => Promise<void>,
): Promise<{ storageRoot: string; cwd: string }> {
  const storageRoot = await createTemporaryStorageRootWithProject(projectId);
  const cwd = path.join(storageRoot, projectId);
  await seed(cwd);
  await commitAll(cwd, 'base');
  return { storageRoot, cwd };
}

/**
 * Branches off the current `main` tip into `branch`, applies `mutate` to the tree, commits it, then
 * returns to `main` — giving a fixture a second local branch whose content differs (setup helper,
 * plain `git`).
 */
async function addLocalBranch(cwd: string, branch: string, mutate: (cwd: string) => Promise<void>): Promise<void> {
  await execFile('git', ['checkout', '-q', '-b', branch], { cwd });
  await mutate(cwd);
  await commitAll(cwd, `${branch} commit`);
  await execFile('git', ['checkout', '-q', 'main'], { cwd });
}

describe('RealGitCommandRunner.createBranch', () => {
  it('creates a branch listBranches then shows, without switching, and rejects a duplicate name', async () => {
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440090');
    const { storageRoot, cwd } = await setupProjectOnMain(projectId.value, async (tree) => {
      await writeFile(path.join(tree, 'base.adoc'), 'base\n');
    });
    const headBefore = await readReference(cwd, 'HEAD');

    const runner = new RealGitCommandRunner(storageRoot);
    const created = await runner.createBranch(projectId, { name: 'feature' });

    expect(created.success).toBe(true);
    if (!created.success) throw new Error('expected success');
    expect(created.value).toEqual({ name: 'feature' });

    // The ref was created but the working tree did not switch to it: HEAD and current branch unchanged.
    expect(await currentBranch(cwd)).toBe('main');
    expect(await readReference(cwd, 'HEAD')).toBe(headBefore);

    const list = await runner.listBranches(projectId);
    expect(list.success).toBe(true);
    if (!list.success) throw new Error('expected success');
    expect(list.value.current).toBe('main');
    expect([...list.value.branches].toSorted()).toEqual(['feature', 'main']);

    const duplicate = await runner.createBranch(projectId, { name: 'feature' });
    expect(duplicate.success).toBe(false);
    if (duplicate.success) throw new Error('expected failure');
    expect(duplicate.error).toBeInstanceOf(GitCommandFailedError);
  });
});

describe('RealGitCommandRunner.listBranches', () => {
  it('returns the checked-out branch and every local branch name', async () => {
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440091');
    const { storageRoot, cwd } = await setupProjectOnMain(projectId.value, async (tree) => {
      await writeFile(path.join(tree, 'base.adoc'), 'base\n');
    });
    await addLocalBranch(cwd, 'develop', async (tree) => {
      await writeFile(path.join(tree, 'develop.adoc'), 'develop\n');
    });

    const runner = new RealGitCommandRunner(storageRoot);
    const list = await runner.listBranches(projectId);

    expect(list.success).toBe(true);
    if (!list.success) throw new Error('expected success');
    expect(list.value.current).toBe('main');
    expect([...list.value.branches].toSorted()).toEqual(['develop', 'main']);
  });
});

describe('RealGitCommandRunner.checkout', () => {
  it('writes only the undo snapshot (no files/) on a clean switch', async () => {
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440089');
    const { storageRoot, cwd } = await setupProjectOnMain(projectId.value, async (tree) => {
      await writeFile(path.join(tree, 'base.adoc'), 'base\n');
    });
    await addLocalBranch(cwd, 'feature', async (tree) => {
      await writeFile(path.join(tree, 'feature.adoc'), 'feature only\n');
    });
    const preSwitchHead = await readReference(cwd, 'HEAD');

    const conflictStageStore = await createTemporaryConflictStageStore();
    const runner = new RealGitCommandRunner(storageRoot, [], undefined, conflictStageStore);
    const result = await runner.checkout(projectId, { branch: 'feature', flush: [], stashLocal: true, operationId: OPERATION_ID });

    expect(result.success).toBe(true);
    if (!result.success) throw new Error('expected success');
    if (result.value.status !== 'switched') throw new Error('expected switched');

    expect(await conflictStageStore.readSnapshot(OPERATION_ID)).toEqual({
      success: true,
      value: {
        preOpHead: preSwitchHead,
        branch: 'feature',
        sourceBranch: 'main',
        result: { headCommit: result.value.headCommit, contentTree: await readReference(cwd, 'HEAD^{tree}') },
      },
    });
    expect(await conflictStageStore.readStages(OPERATION_ID, 'base.adoc')).toEqual({ success: true, value: null });
  });

  it('switches cleanly on an empty flush, landing the target branch delta', async () => {
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440092');
    const { storageRoot, cwd } = await setupProjectOnMain(projectId.value, async (tree) => {
      await writeFile(path.join(tree, 'base.adoc'), 'base\n');
    });
    await addLocalBranch(cwd, 'feature', async (tree) => {
      await writeFile(path.join(tree, 'base.adoc'), 'base v2\n');
      await writeFile(path.join(tree, 'feature.adoc'), 'feature only\n');
    });
    const featureTip = await readReference(cwd, 'feature');

    const runner = new RealGitCommandRunner(storageRoot);
    const result = await runner.checkout(projectId, { branch: 'feature', flush: [], stashLocal: true, operationId: OPERATION_ID });

    expect(result.success).toBe(true);
    if (!result.success) throw new Error('expected success');
    if (result.value.status !== 'switched') throw new Error('expected switched');
    expect(result.value.headCommit).toBe(featureTip);
    expect(await currentBranch(cwd)).toBe('feature');
    expect(result.value.changes).toEqual(
      expect.arrayContaining([
        { type: 'modified', path: 'base.adoc', content: Buffer.from('base v2\n'), mimeType: 'text/asciidoc', base: Buffer.from('base\n') },
        { type: 'added', path: 'feature.adoc', content: Buffer.from('feature only\n'), mimeType: 'text/asciidoc' },
      ]),
    );
    expect(result.value.changes).toHaveLength(2);
  });

  it('carries live edits across the switch as the user’s own uncommitted work, reporting only the branch’s content as arriving', async () => {
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440093');
    const { storageRoot, cwd } = await setupProjectOnMain(projectId.value, async (tree) => {
      await writeFile(path.join(tree, 'base.adoc'), 'base\n');
    });
    await addLocalBranch(cwd, 'feature', async (tree) => {
      await writeFile(path.join(tree, 'feature.adoc'), 'feature only\n');
    });

    const runner = new RealGitCommandRunner(storageRoot);
    const result = await runner.checkout(projectId, {
      branch: 'feature',
      flush: [{ path: 'live.adoc', content: 'live edit\n' }],
      stashLocal: true,
      operationId: OPERATION_ID,
    });

    expect(result.success).toBe(true);
    if (!result.success) throw new Error('expected success');
    if (result.value.status !== 'switched') throw new Error('expected switched');
    expect(await currentBranch(cwd)).toBe('feature');
    // The target branch's own file loaded, and the carried live edit re-applied onto it.
    expect(await readFile(path.join(cwd, 'live.adoc'), 'utf8')).toBe('live edit\n');
    expect(await readFile(path.join(cwd, 'feature.adoc'), 'utf8')).toBe('feature only\n');
    // Only the branch's own file arrives. The carried live edit is the user's own document — the
    // project already holds it — so reporting it as "added" would make the reconciler warn that its
    // path is already occupied.
    expect(result.value.changes).toEqual([
      { type: 'added', path: 'feature.adoc', content: Buffer.from('feature only\n'), mimeType: 'text/asciidoc' },
    ]);
    // It stays uncommitted on the target branch.
    const { stdout: status } = await execFile('git', ['status', '--porcelain'], { cwd });
    expect(status).toBe('?? live.adoc\n');
  });

  it('reports a conflict when a carried edit collides with the target, leaving the project as it was', async () => {
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440094');
    const { storageRoot, cwd } = await setupProjectOnMain(projectId.value, async (tree) => {
      await writeFile(path.join(tree, 'base.adoc'), 'base\n');
    });
    await addLocalBranch(cwd, 'feature', async (tree) => {
      await writeFile(path.join(tree, 'base.adoc'), 'feature version\n');
    });
    const preSwitchHead = await readReference(cwd, 'HEAD');

    const conflictStageStore = await createTemporaryConflictStageStore();
    const runner = new RealGitCommandRunner(storageRoot, [], undefined, conflictStageStore);
    const result = await runner.checkout(projectId, {
      branch: 'feature',
      flush: [{ path: 'base.adoc', content: 'local version\n' }],
      stashLocal: true,
      operationId: OPERATION_ID,
    });

    expect(result.success).toBe(true);
    if (!result.success) throw new Error('expected success');
    if (result.value.status !== 'conflicted') throw new Error('expected conflicted');
    expect(result.value.conflicts).toEqual([{ path: 'base.adoc', isBinary: false }]);

    // While the conflict waits the project stays on its source branch with the edit in place, so that
    // nobody works on a half-switched project.
    expect(await currentBranch(cwd)).toBe('main');
    const { stdout: status } = await execFile('git', ['status', '--porcelain'], { cwd });
    expect(status).toBe(' M base.adoc\n');
    expect(await readFile(path.join(cwd, 'base.adoc'), 'utf8')).toBe('local version\n');

    // "ours" is the target branch's content and "theirs" is the carried local edit, as when git
    // re-applies a stash on the target branch.
    expect(await conflictStageStore.readStages(OPERATION_ID, 'base.adoc')).toEqual({
      success: true,
      value: {
        base: Buffer.from('base\n'),
        ours: Buffer.from('feature version\n'),
        theirs: Buffer.from('local version\n'),
        isBinary: false,
      },
    });

    // The moved local edit is durably preserved in git under `refs/adc/undo/<operationId>`: the ref
    // resolves to a commit whose `base.adoc` still holds the carried edit, recoverable with zero
    // dependence on any editor still being open.
    const backupReference = `refs/adc/undo/${OPERATION_ID.value}`;
    const wipCommit = await readReference(cwd, backupReference);
    expect(wipCommit).toMatch(/^[0-9a-f]{40}$/);
    const { stdout: preserved } = await execFile('git', ['show', `${wipCommit}:base.adoc`], { cwd });
    expect(preserved).toBe('local version\n');

    // The stash stack entry was dropped only AFTER the pin — no lingering stash, no lost work.
    const { stdout: stashList } = await execFile('git', ['stash', 'list'], { cwd });
    expect(stashList.trim()).toBe('');

    // Every switch leaves an undo target, captured before any flush/stash/checkout ran, now carrying
    // the pinned `wipCommit` so a later undo/recovery has the handle to the moved work, plus the
    // `sourceBranch` so the undo returns to it without moving the target branch's ref.
    expect(await conflictStageStore.readSnapshot(OPERATION_ID)).toEqual({
      success: true,
      value: { preOpHead: preSwitchHead, branch: 'feature', wipCommit, sourceBranch: 'main' },
    });
  });

  it('pins a clean switch’s carried edits under the backup ref, never losing the moved work', async () => {
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-44665544009b');
    const { storageRoot, cwd } = await setupProjectOnMain(projectId.value, async (tree) => {
      await writeFile(path.join(tree, 'base.adoc'), 'base\n');
    });
    await addLocalBranch(cwd, 'feature', async (tree) => {
      await writeFile(path.join(tree, 'feature.adoc'), 'feature only\n');
    });
    const preSwitchHead = await readReference(cwd, 'HEAD');

    const conflictStageStore = await createTemporaryConflictStageStore();
    const runner = new RealGitCommandRunner(storageRoot, [], undefined, conflictStageStore);
    // The carried edit does NOT collide with the target branch, so the switch lands cleanly — yet the
    // moved work must still be ref-pinned, closing the quiet clean-switch loss.
    const result = await runner.checkout(projectId, {
      branch: 'feature',
      flush: [{ path: 'live.adoc', content: 'live edit\n' }],
      stashLocal: true,
      operationId: OPERATION_ID,
    });

    expect(result.success).toBe(true);
    if (!result.success) throw new Error('expected success');
    if (result.value.status !== 'switched') throw new Error('expected switched');
    expect(await currentBranch(cwd)).toBe('feature');
    expect(await readFile(path.join(cwd, 'live.adoc'), 'utf8')).toBe('live edit\n');

    // The carried edit is durably pinned under `refs/adc/undo/<operationId>`, recoverable from git
    // independent of any editor.
    const backupReference = `refs/adc/undo/${OPERATION_ID.value}`;
    const wipCommit = await readReference(cwd, backupReference);
    expect(wipCommit).toMatch(/^[0-9a-f]{40}$/);
    const { stdout: preserved } = await execFile('git', ['show', `${wipCommit}:live.adoc`], { cwd });
    expect(preserved).toBe('live edit\n');

    // The snapshot records the pinned commit as its `wipCommit` handle and the `sourceBranch` to
    // return to on undo.
    expect(await conflictStageStore.readSnapshot(OPERATION_ID)).toEqual({
      success: true,
      value: {
        preOpHead: preSwitchHead,
        branch: 'feature',
        wipCommit,
        sourceBranch: 'main',
        result: { headCommit: result.value.headCommit, contentTree: expect.stringMatching(/^[0-9a-f]{40}$/) },
      },
    });
  });

  it('rejects a flush path escaping the working tree, writing nothing and never switching', async () => {
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440095');
    const { storageRoot, cwd } = await setupProjectOnMain(projectId.value, async (tree) => {
      await writeFile(path.join(tree, 'base.adoc'), 'base\n');
    });
    await addLocalBranch(cwd, 'feature', async (tree) => {
      await writeFile(path.join(tree, 'feature.adoc'), 'feature only\n');
    });

    const runner = new RealGitCommandRunner(storageRoot);
    const result = await runner.checkout(projectId, {
      branch: 'feature',
      flush: [{ path: '../escaped-by-checkout-test.adoc', content: 'pwned' }],
      stashLocal: true,
      operationId: OPERATION_ID,
    });

    expect(result.success).toBe(false);
    if (result.success) throw new Error('expected failure');
    expect(result.error).toBeInstanceOf(GitCommandFailedError);
    await expect(stat(path.join(cwd, '..', 'escaped-by-checkout-test.adoc'))).rejects.toThrow();
    expect(await currentBranch(cwd)).toBe('main');
  });

  it('refuses to switch at all when the pre-operation undo snapshot cannot be recorded', async () => {
    // Without a recorded undo target the switch would be irreversible, so it must not start —
    // nothing is flushed, stashed, or checked out.
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440097');
    const { storageRoot, cwd } = await setupProjectOnMain(projectId.value, async (tree) => {
      await writeFile(path.join(tree, 'base.adoc'), 'base\n');
    });
    await addLocalBranch(cwd, 'feature', async (tree) => {
      await writeFile(path.join(tree, 'feature.adoc'), 'feature only\n');
    });
    const store = await FailingConflictStageStore.create('writeSnapshot');

    const runner = new RealGitCommandRunner(storageRoot, [], undefined, store);
    const result = await runner.checkout(projectId, {
      branch: 'feature',
      flush: [{ path: 'live.adoc', content: 'live edit\n' }],
      stashLocal: true,
      operationId: OPERATION_ID,
    });

    expect(result.success).toBe(false);
    if (result.success) throw new Error('expected failure');
    expect(result.error.message).toBe('The pre-operation snapshot could not be recorded.');
    expect(await currentBranch(cwd)).toBe('main');
    await expect(stat(path.join(cwd, 'live.adoc'))).rejects.toThrow();
  });

  it('fails a conflicted switch when the captured stages cannot be recorded, leaving the project as it was', async () => {
    // A conflict whose stages were not captured can never be resolved, so it must surface as a
    // failure — with the project back on its source branch and the edit still in it.
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-44665544009a');
    const { storageRoot, cwd } = await setupProjectOnMain(projectId.value, async (tree) => {
      await writeFile(path.join(tree, 'base.adoc'), 'base\n');
    });
    await addLocalBranch(cwd, 'feature', async (tree) => {
      await writeFile(path.join(tree, 'base.adoc'), 'feature version\n');
    });
    const store = await FailingConflictStageStore.create('writeStages');

    const runner = new RealGitCommandRunner(storageRoot, [], undefined, store);
    const result = await runner.checkout(projectId, {
      branch: 'feature',
      flush: [{ path: 'base.adoc', content: 'local version\n' }],
      stashLocal: true,
      operationId: OPERATION_ID,
    });

    expect(result.success).toBe(false);
    if (result.success) throw new Error('expected failure');
    expect(result.error.message).toBe('The conflict could not be recorded.');
    expect(await currentBranch(cwd)).toBe('main');
    const { stdout: status } = await execFile('git', ['status', '--porcelain'], { cwd });
    expect(status).toBe(' M base.adoc\n');
    expect(await readFile(path.join(cwd, 'base.adoc'), 'utf8')).toBe('local version\n');
  });

  it('returns GitCommandFailedError for a non-existent target branch', async () => {
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440096');
    const { storageRoot, cwd } = await setupProjectOnMain(projectId.value, async (tree) => {
      await writeFile(path.join(tree, 'base.adoc'), 'base\n');
    });

    const runner = new RealGitCommandRunner(storageRoot);
    const result = await runner.checkout(projectId, { branch: 'no-such-branch', flush: [], stashLocal: true, operationId: OPERATION_ID });

    expect(result.success).toBe(false);
    if (result.success) throw new Error('expected failure');
    expect(result.error).toBeInstanceOf(GitCommandFailedError);
    expect(await currentBranch(cwd)).toBe('main');
  });
});

describe('RealGitCommandRunner.restoreToSnapshot', () => {
  it('reverts a conflicted branch switch by returning to the source branch WITHOUT moving the target branch ref', async () => {
    // The critical anti-corruption case: the switch tried the TARGET branch before it found the
    // conflict. Neither pausing nor abandoning may move that branch's ref onto the source commit, which
    // would orphan the target branch's own commit, and the project must stay on the SOURCE branch.
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-4466554400a0');
    const { storageRoot, cwd } = await setupProjectOnMain(projectId.value, async (tree) => {
      await writeFile(path.join(tree, 'base.adoc'), 'base\n');
    });
    // Branch B (`feature`) carries its OWN commit — a tip distinct from `main` (source A) — and its
    // `base.adoc` differs so the carried live edit collides on the switch.
    await addLocalBranch(cwd, 'feature', async (tree) => {
      await writeFile(path.join(tree, 'base.adoc'), 'feature version\n');
    });
    const sourceTip = await readReference(cwd, 'main');
    const featureTipBefore = await readReference(cwd, 'feature');

    const conflictStageStore = await createTemporaryConflictStageStore();
    const runner = new RealGitCommandRunner(storageRoot, [], undefined, conflictStageStore);

    const switched = await runner.checkout(projectId, {
      branch: 'feature',
      flush: [{ path: 'base.adoc', content: 'local version\n' }],
      stashLocal: true,
      operationId: OPERATION_ID,
    });
    expect(switched.success).toBe(true);
    if (!switched.success) throw new Error('expected success');
    if (switched.value.status !== 'conflicted') throw new Error('expected conflicted');
    // The conflicted switch left HEAD on the source branch and recorded both branches.
    expect(await currentBranch(cwd)).toBe('main');
    expect(await conflictStageStore.readSnapshot(OPERATION_ID)).toEqual({
      success: true,
      value: { preOpHead: sourceTip, branch: 'feature', wipCommit: expect.any(String), sourceBranch: 'main' },
    });

    const restored = await runner.restoreToSnapshot(projectId, { operationId: OPERATION_ID, landed: false });

    expect(restored.success).toBe(true);
    if (!restored.success) throw new Error('expected success');
    // (a) HEAD is back on the SOURCE branch, and the outcome reports it so the domain can follow.
    expect(restored.value.branch).toBe('main');
    expect(await currentBranch(cwd)).toBe('main');
    // (b) the TARGET branch's ref was NOT moved — no data loss, its own commit still reachable.
    expect(await readReference(cwd, 'feature')).toBe(featureTipBefore);
    expect(await readReference(cwd, 'main')).toBe(sourceTip);
    // (c) the source branch's content is back WITH the moved edit restored as an uncommitted change —
    //     the exact state before the switch, not the bare source branch.
    expect(await readFile(path.join(cwd, 'base.adoc'), 'utf8')).toBe('local version\n');
    const { stdout: status } = await execFile('git', ['status', '--porcelain'], { cwd });
    expect(status).toBe(' M base.adoc\n');
    // (d) the moved edit is still pinned under the backup ref too.
    const backupReference = `refs/adc/undo/${OPERATION_ID.value}`;
    const wipCommit = await readReference(cwd, backupReference);
    expect(wipCommit).toMatch(/^[0-9a-f]{40}$/);
    const { stdout: preserved } = await execFile('git', ['show', `${wipCommit}:base.adoc`], { cwd });
    expect(preserved).toBe('local version\n');
  });

  it('reverts a pull by resetting the same branch to preOpHead (no sourceBranch recorded)', async () => {
    // A pull stays on one branch and records no `sourceBranch`, so its undo keeps the in-place
    // `reset --hard <preOpHead>` — moving the CURRENT branch's ref back is exactly right here.
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-4466554400a1');
    const { storageRoot, cwd } = await setupProjectOnMain(projectId.value, async (tree) => {
      await writeFile(path.join(tree, 'base.adoc'), 'base\n');
    });
    const preOpHead = await readReference(cwd, 'HEAD');
    // Advance `main` past the pre-op tip, as a landed pull's merge commit would.
    await writeFile(path.join(cwd, 'base.adoc'), 'base v2\n');
    await commitAll(cwd, 'pulled changes');
    const advancedTip = await readReference(cwd, 'main');
    expect(advancedTip).not.toBe(preOpHead);

    const conflictStageStore = await createTemporaryConflictStageStore();
    // A pull-shaped snapshot: preOpHead + branch, and deliberately NO sourceBranch.
    await conflictStageStore.writeSnapshot(OPERATION_ID, {
      preOpHead,
      branch: 'main',
      result: { headCommit: advancedTip, contentTree: await readReference(cwd, 'HEAD^{tree}') },
    });

    const runner = new RealGitCommandRunner(storageRoot, [], undefined, conflictStageStore);
    const restored = await runner.restoreToSnapshot(projectId, { operationId: OPERATION_ID });

    expect(restored.success).toBe(true);
    if (!restored.success) throw new Error('expected success');
    expect(restored.value.branch).toBe('main');
    expect(restored.value.headCommit).toBe(preOpHead);
    // Still on the same branch, and its ref was reset back to the pre-op tip.
    expect(await currentBranch(cwd)).toBe('main');
    expect(await readReference(cwd, 'main')).toBe(preOpHead);
    expect(await readFile(path.join(cwd, 'base.adoc'), 'utf8')).toBe('base\n');
  });
});
