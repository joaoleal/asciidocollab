import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { GitOperationId } from '@asciidocollab/domain';
import { FilesystemConflictStageStore } from '../../src/git/filesystem-conflict-stage-store.js';
import { commitProjectFiles, readCommit } from '../../src/git/publishable-history.js';
import { recordDiscard } from '../../src/git/recorded-discard.js';
import { runGitCommand } from '../../src/git/run-git-command.js';
import { COMMIT_AUTHOR } from '../helpers/commit-author.js';
import { FailingConflictStageStore } from '../helpers/failing-conflict-stage-store.js';
import { createTemporaryWorkingTree } from '../helpers/temporary-git-repo.js';
import { createTestTemporaryDirectory } from '../helpers/temporary-directory.js';

const OPERATION_ID = GitOperationId.create('550e8400-e29b-41d4-a716-446655440003');

/** A working tree with one commit holding `document.adoc`. */
async function committedProject(): Promise<{ cwd: string; head: string }> {
  const cwd = await createTemporaryWorkingTree();
  await writeFile(path.join(cwd, 'document.adoc'), '= Title\n');
  await commitProjectFiles(cwd, COMMIT_AUTHOR);
  const head = await readCommit(cwd, 'HEAD');
  if (head === null) throw new Error('the commit was not made');
  return { cwd, head };
}

describe('recordDiscard', () => {
  it('records nothing when there is nowhere to keep it', async () => {
    const { cwd } = await committedProject();

    expect(await recordDiscard({ cwd, operationId: OPERATION_ID, store: undefined }, ['document.adoc'], undefined)).toBeNull();
  });

  it('records nothing in a project without a commit to go back to', async () => {
    const cwd = await createTemporaryWorkingTree();
    const store = new FilesystemConflictStageStore(await createTestTemporaryDirectory('git-worker-test-discard-store-'));

    expect(await recordDiscard({ cwd, operationId: OPERATION_ID, store }, ['document.adoc'], undefined)).toBeNull();
  });

  it('records a discard of a project without uncommitted work as landing on the commit it is on', async () => {
    const { cwd, head } = await committedProject();
    const store = new FilesystemConflictStageStore(await createTestTemporaryDirectory('git-worker-test-discard-store-'));

    const snapshot = await recordDiscard({ cwd, operationId: OPERATION_ID, store }, ['document.adoc'], undefined);

    expect(snapshot).toMatchObject({ preOpHead: head, branch: 'main', result: { headCommit: head }, discardedPaths: ['document.adoc'] });
    expect(snapshot).not.toHaveProperty('wipCommit');
    expect(await store.readSnapshot(OPERATION_ID)).toEqual({ success: true, value: snapshot });
  });

  it('keeps the present work, and takes the files from the commit it is asked to, on a detached HEAD', async () => {
    const { cwd, head: first } = await committedProject();
    await writeFile(path.join(cwd, 'document.adoc'), '= Second\n');
    await commitProjectFiles(cwd, COMMIT_AUTHOR);
    const second = await readCommit(cwd, 'HEAD');
    await runGitCommand(cwd, { command: 'checkout', flags: ['-q', '--detach'] });
    await writeFile(path.join(cwd, 'document.adoc'), '= Typed since\n');
    await writeFile(path.join(cwd, 'added.adoc'), 'added since\n');
    const store = new FilesystemConflictStageStore(await createTestTemporaryDirectory('git-worker-test-discard-store-'));

    const snapshot = await recordDiscard({ cwd, operationId: OPERATION_ID, store }, ['document.adoc', 'added.adoc'], first);

    expect(snapshot).toMatchObject({ preOpHead: second, branch: 'HEAD', wipCommit: expect.any(String) });
    const contentTree = snapshot?.result?.contentTree ?? '';
    const { stdout } = await runGitCommand(cwd, { command: 'cat-file', flags: ['-p'], positionals: [`${contentTree}:document.adoc`] });
    expect(stdout).toBe('= Title\n');
    const listed = await runGitCommand(cwd, { command: 'ls-tree', flags: ['--name-only'], positionals: [contentTree] });
    expect(listed.stdout.split('\n')).not.toContain('added.adoc');
  });

  it('fails when what it is about to do can not be recorded', async () => {
    const { cwd } = await committedProject();
    await writeFile(path.join(cwd, 'document.adoc'), '= Edited\n');
    const store = await FailingConflictStageStore.create('writeSnapshot');

    await expect(recordDiscard({ cwd, operationId: OPERATION_ID, store }, ['document.adoc'], undefined)).rejects.toThrow(
      /could not be recorded/,
    );
  });
});
