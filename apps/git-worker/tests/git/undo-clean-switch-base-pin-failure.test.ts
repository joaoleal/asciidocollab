// Regresses the LAST way a clean branch switch could still lose the user's moved work outright.
//
// A clean switch shelves the flushed live edits with `git stash push`, checks out the target branch,
// and pops them back. The successful pop CONSUMES the stash stack entry, so from that moment the
// shelved commit is DANGLING: the only copies are the working-tree files — which are not durable (an
// undo's `checkout --force`, or the next edit, replaces them) — and the
// `refs/adc/undo/<operationId>` pin the switch takes afterwards. That pin used to be guarded on
// `undoPointEstablished`, so if the op's BASE `update-ref` had failed earlier (no undo point, no
// snapshot), the pin was skipped and the moved edits were left with NO git handle at all. Nothing
// deleted them; they simply became unreachable and gc-eligible.
//
// The fix pins regardless. The resulting ref has no snapshot behind it, which is deliberate: it is a
// RECOVERY HANDLE, not an undo point (see `backup-references.ts` for the namespace's one-directional
// rule), so retention must neither reclaim it on sight nor mistake it for something undo can use.
//
// Failing the specific `update-ref` that pins the base ref means intercepting the static import
// inside `merge-conflict-ops.ts`; as in `undo-snapshot-reference-invariant.test.ts`, native ESM makes
// `jest.mock()` useless for that, so the mock is registered with `jest.unstable_mockModule` and the
// code under test is loaded via a dynamic `import()` afterwards.
import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GitOperationId, ProjectId } from '@asciidocollab/domain';
import * as RealRunGitCommand from '../../src/git/run-git-command.js';
import type { GitCommandResult, GitCommandSpec } from '../../src/git/run-git-command.js';
import { FilesystemConflictStageStore } from '../../src/git/filesystem-conflict-stage-store.js';
import { commitAll, createTemporaryStorageRootWithProject } from '../helpers/temporary-git-repo.js';
import { createTestTemporaryDirectory } from '../helpers/temporary-directory.js';

const execFile = promisify(execFileCallback);

// See `undo-snapshot-reference-invariant.test.ts` for why the specifier is an absolute path to the
// `.ts` source rather than a relative `.js` one.
const RUN_GIT_COMMAND_MODULE = fileURLToPath(new URL('../../src/git/run-git-command.ts', import.meta.url));

/** The switch under test. */
const OPERATION_ID = GitOperationId.create('550e8400-e29b-41d4-a716-446655440801');
/** A prior operation holding the project's one complete undo point (ref + snapshot). */
const PRIOR_OPERATION_ID = GitOperationId.create('550e8400-e29b-41d4-a716-446655440802');

/** The backup ref namespace each content op pins its moved work under. */
function backupReference(operationId: GitOperationId): string {
  return `refs/adc/undo/${operationId.value}`;
}

/** Reads the tip commit of a ref, or null when it does not exist. */
async function readReferenceOrNull(cwd: string, reference: string): Promise<string | null> {
  try {
    const { stdout } = await execFile('git', ['rev-parse', '--verify', '--quiet', reference], { cwd });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

/** Reads one file's content out of a commit, proving the moved work is still recoverable from git. */
async function readFileAtCommit(cwd: string, commit: string, filePath: string): Promise<string> {
  const { stdout } = await execFile('git', ['show', `${commit}:${filePath}`], { cwd });
  return stdout;
}

/** A fresh `FilesystemConflictStageStore` rooted OUTSIDE every project's working tree. */
async function createTemporaryConflictStageStore(): Promise<FilesystemConflictStageStore> {
  const root = await createTestTemporaryDirectory('git-worker-test-conflict-store-');
  return new FilesystemConflictStageStore(root);
}

/**
 * Builds a project on `main` with `base.adoc`, plus a `feature` branch that adds an UNRELATED file —
 * so a flushed `live.adoc` pops cleanly onto the target branch (setup uses plain `git`, never the
 * code under test).
 */
async function setupCleanSwitch(projectId: string): Promise<{ storageRoot: string; cwd: string }> {
  const storageRoot = await createTemporaryStorageRootWithProject(projectId);
  const cwd = path.join(storageRoot, projectId);

  await writeFile(path.join(cwd, 'base.adoc'), 'base\n');
  await commitAll(cwd, 'base');

  await execFile('git', ['checkout', '-q', '-b', 'feature'], { cwd });
  await writeFile(path.join(cwd, 'feature.adoc'), 'feature only\n');
  await commitAll(cwd, 'feature adds feature.adoc');
  await execFile('git', ['checkout', '-q', 'main'], { cwd });

  return { storageRoot, cwd };
}

/**
 * Wraps the real `runGitCommand` so the `failOnOccurrence`-th call matching `matches` throws instead
 * of running for real; every other call delegates untouched. (Same helper shape as
 * `undo-snapshot-reference-invariant.test.ts`.)
 */
function createFailOnNthMatchRunGitCommand(
  matches: (spec: GitCommandSpec) => boolean,
  failOnOccurrence: number,
): typeof RealRunGitCommand.runGitCommand {
  let occurrence = 0;
  return async (cwd: string, spec: GitCommandSpec): Promise<GitCommandResult> => {
    if (matches(spec)) {
      occurrence += 1;
      if (occurrence === failOnOccurrence) {
        throw new Error('injected base backup-ref pin failure');
      }
    }
    return RealRunGitCommand.runGitCommand(cwd, spec);
  };
}

beforeEach(() => {
  jest.resetModules();
});

describe('MergeConflictOps.checkout (a clean switch whose base pin failed still keeps a handle on the moved work)', () => {
  it('pins the shelved commit under the backup ref even with no undo point, and leaves the prior op’s undo point alone', async () => {
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440810');
    const { storageRoot, cwd } = await setupCleanSwitch(projectId.value);
    const store = await createTemporaryConflictStageStore();

    // A prior op holds the project's one complete undo point: a backup ref and its snapshot.
    const { stdout: priorCommitOutput } = await execFile('git', ['rev-parse', 'HEAD'], { cwd });
    const priorCommit = priorCommitOutput.trim();
    await execFile('git', ['update-ref', backupReference(PRIOR_OPERATION_ID), priorCommit], { cwd });
    const priorSnapshot = { preOpHead: priorCommit, branch: 'main' };
    expect(await store.writeSnapshot(PRIOR_OPERATION_ID, priorSnapshot)).toEqual({ success: true, value: undefined });

    // Fail the FIRST `update-ref` this switch issues — the base pin at `preSwitchHead`. The op then
    // records no undo point and writes no snapshot, which is the state the skipped pin lived in.
    jest.unstable_mockModule(RUN_GIT_COMMAND_MODULE, () => ({
      ...RealRunGitCommand,
      runGitCommand: createFailOnNthMatchRunGitCommand((spec) => spec.command === 'update-ref', 1),
    }));
    const { MergeConflictOps } = await import('../../src/git/merge-conflict-ops.js');
    const mergeConflictOps = new MergeConflictOps(storageRoot, store);

    const result = await mergeConflictOps.checkout(projectId, {
      branch: 'feature',
      flush: [{ path: 'live.adoc', content: 'live edit\n' }],
      stashLocal: true,
      operationId: OPERATION_ID,
    });

    // A failed best-effort pin never tears the switch down — it still lands cleanly.
    expect(result.success).toBe(true);
    if (!result.success) throw new Error('expected the switch to succeed');
    expect(result.value.status).toBe('switched');

    // The pop consumed the stash stack entry, so nothing but a ref can keep the shelved commit alive.
    const { stdout: stashList } = await execFile('git', ['stash', 'list'], { cwd });
    expect(stashList.trim()).toBe('');

    // THE REGRESSION: the moved work still has a git handle. The ref resolves, and the commit it
    // names still holds the carried edit — recoverable even after an undo or a later edit replaces
    // the working-tree copy.
    const pinned = await readReferenceOrNull(cwd, backupReference(OPERATION_ID));
    expect(pinned).toMatch(/^[0-9a-f]{40}$/);
    if (pinned === null) throw new Error('expected the shelved commit to stay pinned under the backup ref');
    expect(await readFileAtCommit(cwd, pinned, 'live.adoc')).toBe('live edit\n');

    // It is a RECOVERY HANDLE, not an undo point: no snapshot was recorded (the base pin that
    // precedes one failed), so nothing can mistake this ref for something undo knows how to use.
    expect(await store.readSnapshot(OPERATION_ID)).toEqual({ success: true, value: null });

    // And because this op established no undo point, its inline prune never ran: the PRIOR op's
    // complete undo point — the only one the project can actually undo to — survives intact.
    expect(await readReferenceOrNull(cwd, backupReference(PRIOR_OPERATION_ID))).toBe(priorCommit);
    expect(await store.readSnapshot(PRIOR_OPERATION_ID)).toEqual({ success: true, value: priorSnapshot });
  });
});
