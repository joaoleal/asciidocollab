import { LandingUnfinishedError } from '../../../src/errors/git/landing-unfinished';
import { GitOperationId } from '../../../src/value-objects/ids/git-operation-id';
import { DiscardChangesUseCase } from '../../../src/use-cases/git/discard-changes';
import { PreviewDiscardUseCase } from '../../../src/use-cases/git/preview-discard';
import { AUDIT_GIT_CHANGES_DISCARDED } from '../../../src/audit-actions';
import { InsufficientRoleError } from '../../../src/errors/git/insufficient-role';
import { RepositoryNotConnectedError } from '../../../src/errors/git/repository-not-connected';
import { GitOperationInProgressError } from '../../../src/errors/git/git-operation-in-progress';
import { GitCommandFailedError } from '../../../src/errors/git/git-command-failed';
import { ChangesOutdatedError } from '../../../src/errors/git/changes-outdated';
import { ChangesNotSettledError } from '../../../src/errors/git/changes-not-settled';
import { ValidationError } from '../../../src/errors/common/validation-error';
import { ProjectMember } from '../../../src/entities/project-member';
import { GitRepository } from '../../../src/entities/git-repository';
import { GitRepositoryId } from '../../../src/value-objects/ids/git-repository-id';
import { GitProvider } from '../../../src/value-objects/project/git-provider';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { UserId } from '../../../src/value-objects/ids/user-id';
import { Role } from '../../../src/value-objects/identity/role';
import type { GitMergeFileChange, GitPendingChange } from '../../../src/ports/git/git-command-runner';
import type { FileChangeReconciler } from '../../../src/use-cases/git/pull-changes';
import { InMemoryProjectMemberRepository } from '../../ports/project/in-memory-project-member.repository';
import { InMemoryAuditLogRepository } from '../../ports/admin/in-memory-audit-log.repository';
import { InMemoryGitRepositoryRepository } from '../../ports/project/in-memory-git-repository.repository';
import { InMemoryGitCommandRunner } from '../../ports/git/in-memory-git-command-runner';
import { InMemoryConflictStageStore } from '../../ports/git/in-memory-conflict-stage-store';
import { InMemoryGitOperationRepository } from '../../ports/git/in-memory-git-operation-repository';
import { InMemoryCollaborativeWritebackFlusher } from '../../ports/storage/in-memory-collaborative-writeback-flusher';

const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440000');
const ACTOR_ID = UserId.create('550e8400-e29b-41d4-a716-446655440001');
const REPO_ID = GitRepositoryId.create('550e8400-e29b-41d4-a716-446655440099');

const DISCARD_PATH = 'chapters/intro.adoc';
const RESTORED_CONTENT = Buffer.from('= Introduction\nCommitted content', 'utf8');
const CHANGE_SET: GitMergeFileChange[] = [
  { type: 'modified', path: DISCARD_PATH, content: RESTORED_CONTENT, mimeType: 'text/asciidoc' },
];
const RESTORED_PATHS = [DISCARD_PATH];
const COMMIT = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
const EDITED: GitPendingChange = { path: DISCARD_PATH, changeType: 'modified', state: 'unstaged' };

function makeReconciler(): FileChangeReconciler & { apply: jest.Mock } {
  return {
    apply: jest.fn().mockResolvedValue({ success: true, value: { changedPaths: RESTORED_PATHS, anomalies: [] } }),
  };
}

async function memberRepoWithRole(role: string | null): Promise<InMemoryProjectMemberRepository> {
  const repo = new InMemoryProjectMemberRepository();
  if (role) {
    await repo.addMember(new ProjectMember(PROJECT_ID, ACTOR_ID, Role.create(role)));
  }
  return repo;
}

interface Harness {
  useCase: DiscardChangesUseCase;
  preview: PreviewDiscardUseCase;
  flusher: InMemoryCollaborativeWritebackFlusher;
  commandRunner: InMemoryGitCommandRunner;
  gitOperationRepo: InMemoryGitOperationRepository;
  auditRepo: InMemoryAuditLogRepository;
  conflictStageStore: InMemoryConflictStageStore;
  reconciler: FileChangeReconciler & { apply: jest.Mock };
}

interface HarnessOptions {
  role?: string | null;
  connected?: boolean;
}

async function buildHarness(options: HarnessOptions = {}): Promise<Harness> {
  const { role = 'editor', connected = true } = options;

  const memberRepo = await memberRepoWithRole(role);
  const auditRepo = new InMemoryAuditLogRepository();
  const gitRepositoryRepo = new InMemoryGitRepositoryRepository();
  const commandRunner = new InMemoryGitCommandRunner();
  const gitOperationRepo = new InMemoryGitOperationRepository();
  const reconciler = makeReconciler();
  const conflictStageStore = new InMemoryConflictStageStore();
  const flusher = new InMemoryCollaborativeWritebackFlusher();
  seedPending(commandRunner, [EDITED]);
  commandRunner.seedHeadCommit(PROJECT_ID, COMMIT);
  commandRunner.seedWorkingFile(PROJECT_ID, DISCARD_PATH, 'edited once');
  commandRunner.seedFileVersions(PROJECT_ID, { old: { kind: 'absent' }, new: { kind: 'tooLarge' } });

  if (connected) {
    await gitRepositoryRepo.save(
      new GitRepository(
        REPO_ID,
        PROJECT_ID,
        GitProvider.create('github'),
        'https://github.com/example/repo.git',
        PROJECT_ID.value,
      ),
    );
  }

  const useCase = new DiscardChangesUseCase(
    memberRepo,
    auditRepo,
    gitRepositoryRepo,
    gitOperationRepo,
    commandRunner,
    conflictStageStore,
    reconciler,
    flusher,
  );
  const preview = new PreviewDiscardUseCase(memberRepo, auditRepo, gitRepositoryRepo, commandRunner, flusher);

  return { useCase, preview, flusher, commandRunner, conflictStageStore, gitOperationRepo, auditRepo, reconciler };
}

/** Replaces the project's pending changes, as git would report them. */
function seedPending(commandRunner: InMemoryGitCommandRunner, changes: readonly GitPendingChange[]): void {
  commandRunner.seedStatus(PROJECT_ID, { currentBranch: 'main', changes });
}

function discardInput(overrides: Partial<{ paths: readonly string[]; fromCommit: string; fingerprint: string }> = {}) {
  return {
    actorId: ACTOR_ID,
    projectId: PROJECT_ID,
    paths: overrides.paths ?? [DISCARD_PATH],
    fingerprint: overrides.fingerprint ?? 'never reviewed',
    fromCommit: overrides.fromCommit,
  };
}

/** Lists the changes at stake as the dialog would, and returns what a confirmation sends back. */
async function reviewed(
  harness: Harness,
  overrides: Partial<{ paths: readonly string[]; fromCommit: string }> = {},
) {
  const [path] = overrides.paths ?? [DISCARD_PATH];
  const listed = await harness.preview.execute({
    actorId: ACTOR_ID,
    projectId: PROJECT_ID,
    ...(overrides.fromCommit === undefined ? {} : { restore: { path, fromCommit: overrides.fromCommit } }),
  });
  if (!listed.success) throw listed.error;
  return discardInput({ ...overrides, fingerprint: listed.value.fingerprint });
}

describe('DiscardChangesUseCase', () => {
  test('a VIEWER is denied with InsufficientRoleError, the denial is audited, and neither the runner nor the reconciler is called', async () => {
    const harness = await buildHarness({ role: 'viewer' });

    const result = await harness.useCase.execute(discardInput());

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(InsufficientRoleError);
    expect(harness.commandRunner.discardChangesCalls).toHaveLength(0);
    expect(harness.reconciler.apply).not.toHaveBeenCalled();

    const audits = await harness.auditRepo.findByProjectId(PROJECT_ID);
    expect(audits).toHaveLength(1);
  });

  test('a project with no connected repository refuses with RepositoryNotConnectedError and the runner is never called', async () => {
    const harness = await buildHarness({ connected: false });

    const result = await harness.useCase.execute(discardInput());

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(RepositoryNotConnectedError);
    expect(harness.commandRunner.discardChangesCalls).toHaveLength(0);
  });

  test('discarding to HEAD lands the runner change-set through the reconciler and returns its restored paths', async () => {
    const harness = await buildHarness();
    harness.commandRunner.seedDiscardChanges(PROJECT_ID, CHANGE_SET);

    const result = await harness.useCase.execute(await reviewed(harness));

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value).toEqual({ restoredPaths: RESTORED_PATHS });

    expect(harness.reconciler.apply).toHaveBeenCalledTimes(1);
    expect(harness.reconciler.apply).toHaveBeenCalledWith(PROJECT_ID, CHANGE_SET, 'discard');

    expect(harness.commandRunner.discardChangesCalls).toHaveLength(1);
    expect(harness.commandRunner.discardChangesCalls[0].input).toEqual({
      operationId: expect.any(GitOperationId),
      paths: [DISCARD_PATH],
      fromCommit: undefined,
    });
  });

  test('restoring from a chosen commit passes fromCommit and paths through to the runner', async () => {
    const harness = await buildHarness();
    harness.commandRunner.seedDiscardChanges(PROJECT_ID, CHANGE_SET);
    const commit = COMMIT;

    await harness.useCase.execute(await reviewed(harness, { paths: [DISCARD_PATH], fromCommit: commit }));

    expect(harness.commandRunner.discardChangesCalls).toHaveLength(1);
    expect(harness.commandRunner.discardChangesCalls[0].input).toEqual({
      operationId: expect.any(GitOperationId),
      paths: [DISCARD_PATH],
      fromCommit: commit,
    });
  });

  test('the work runs inside the single-flight guard, and a refusal surfaces flat', async () => {
    const harness = await buildHarness();
    harness.commandRunner.seedDiscardChanges(PROJECT_ID, CHANGE_SET);
    await harness.gitOperationRepo.enqueue({
      projectId: PROJECT_ID,
      kind: 'PUSH',
      triggeredByUserId: ACTOR_ID,
    });

    const result = await harness.useCase.execute(await reviewed(harness));

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(GitOperationInProgressError);
    expect(harness.commandRunner.discardChangesCalls).toHaveLength(0);
    expect(harness.reconciler.apply).not.toHaveBeenCalled();
  });

  test('all-or-nothing: a failing discardChanges never reaches the reconciler and its error propagates', async () => {
    const harness = await buildHarness();
    harness.commandRunner.seedDiscardChangesFailure(PROJECT_ID, new GitCommandFailedError('git checkout failed'));

    const result = await harness.useCase.execute(await reviewed(harness));

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(GitCommandFailedError);
    expect(harness.reconciler.apply).not.toHaveBeenCalled();
  });

  test('a reconciler failure propagates unchanged from execute', async () => {
    const harness = await buildHarness();
    harness.commandRunner.seedDiscardChanges(PROJECT_ID, CHANGE_SET);
    harness.reconciler.apply.mockResolvedValue({
      success: false,
      error: new GitCommandFailedError('collaboration source unreachable'),
    });

    const result = await harness.useCase.execute(await reviewed(harness));

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(GitCommandFailedError);
  });

  test('a successful discard records an AUDIT_GIT_CHANGES_DISCARDED audit entry with the restored count', async () => {
    const harness = await buildHarness();
    harness.commandRunner.seedDiscardChanges(PROJECT_ID, CHANGE_SET);

    const result = await harness.useCase.execute(await reviewed(harness));
    expect(result.success).toBe(true);

    const entries = await harness.auditRepo.findByProjectId(PROJECT_ID);
    const entry = entries.find((entry) => entry.action === AUDIT_GIT_CHANGES_DISCARDED);
    expect(entry).toBeDefined();
    expect(entry?.metadata).toMatchObject({ count: RESTORED_PATHS.length });
  });
});

/** Runs the discard and asserts it was refused as outdated with nothing touched. */
async function expectRefusedUntouched(harness: Harness, input: ReturnType<typeof discardInput>): Promise<void> {
  const result = await harness.useCase.execute(input);
  expect(result.success).toBe(false);
  if (!result.success) expect(result.error).toBeInstanceOf(ChangesOutdatedError);
  expect(harness.commandRunner.discardChangesCalls).toHaveLength(0);
  expect(harness.reconciler.apply).not.toHaveBeenCalled();
}

describe('DiscardChangesUseCase — only what the user reviewed is ever discarded', () => {
  test('a discard that never reviewed the changes is refused', async () => {
    const harness = await buildHarness();
    await expectRefusedUntouched(harness, discardInput());
  });

  test('a refused discard records why on its ended operation, so a caller that lost the answer can say so', async () => {
    const harness = await buildHarness();
    await expectRefusedUntouched(harness, discardInput());

    const ended = await harness.gitOperationRepo.findMostRecentByKind(PROJECT_ID, 'DISCARD');
    expect(ended).toMatchObject({ state: 'ABORTED', errorCode: 'ChangesOutdatedError' });
  });

  test('a reviewed file edited again afterwards refuses the discard', async () => {
    const harness = await buildHarness();
    const input = await reviewed(harness);
    harness.commandRunner.seedWorkingFile(PROJECT_ID, DISCARD_PATH, 'edited twice');
    await expectRefusedUntouched(harness, input);
  });

  test('a change that appeared after the review refuses the discard, even though it was not selected', async () => {
    const harness = await buildHarness();
    const input = await reviewed(harness);
    seedPending(harness.commandRunner, [EDITED, { path: 'new.adoc', changeType: 'added', state: 'untracked' }]);
    await expectRefusedUntouched(harness, input);
  });

  test('a reviewed change that became a deletion refuses the discard', async () => {
    const harness = await buildHarness();
    const input = await reviewed(harness);
    seedPending(harness.commandRunner, [{ ...EDITED, changeType: 'removed' }]);
    harness.commandRunner.seedWorkingFile(PROJECT_ID, DISCARD_PATH, null);
    await expectRefusedUntouched(harness, input);
  });

  test('a commit or branch switch since the review refuses the discard, because it would restore other content', async () => {
    const committed = await buildHarness();
    const beforeCommit = await reviewed(committed);
    committed.commandRunner.seedHeadCommit(PROJECT_ID, 'f'.repeat(40));
    await expectRefusedUntouched(committed, beforeCommit);

    const switched = await buildHarness();
    const beforeSwitch = await reviewed(switched);
    switched.commandRunner.seedStatus(PROJECT_ID, { currentBranch: 'other', changes: [EDITED] });
    await expectRefusedUntouched(switched, beforeSwitch);
  });

  test('a path that is not a pending change can never be discarded, whatever fingerprint comes with it', async () => {
    const harness = await buildHarness();
    const input = await reviewed(harness);
    await expectRefusedUntouched(harness, { ...input, paths: [DISCARD_PATH, 'build/ignored.log'] });
  });

  test('pending live edits are landed before the list is compared, and a failure to land them refuses', async () => {
    const harness = await buildHarness();
    const input = await reviewed(harness);
    const activeDuringFlush: (string | undefined)[] = [];
    const flush = harness.flusher.flushPendingWritebacks.bind(harness.flusher);
    harness.flusher.flushPendingWritebacks = async (projectId, options) => {
      const active = await harness.gitOperationRepo.findActiveOperation(projectId);
      activeDuringFlush.push(active?.kind);
      return flush(projectId, options);
    };
    harness.flusher.failNext(new Error('collaboration server unreachable'));

    const result = await harness.useCase.execute(input);

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ChangesNotSettledError);
    expect(harness.commandRunner.discardChangesCalls).toHaveLength(0);
    // The project is locked while its changes are compared with the list, and free again after the refusal.
    expect(activeDuringFlush).toEqual(['DISCARD']);
    expect(await harness.gitOperationRepo.findActiveOperation(input.projectId)).toBeNull();
    expect(harness.flusher.flushedProjects).toHaveLength(2);
    // The preview must not write while somebody else's git action runs; the discard holds the project.
    expect(harness.flusher.forRunningGitAction).toEqual([false, true]);
  });

  test('discarding a renamed file brings the old one back as well as removing the new one; a copy leaves its source alone', async () => {
    const harness = await buildHarness();
    seedPending(harness.commandRunner, [
      { path: 'new.adoc', previousPath: 'old.adoc', changeType: 'renamed', state: 'untracked' },
      { path: 'copy.adoc', previousPath: 'source.adoc', changeType: 'copied', state: 'untracked' },
    ]);

    const result = await harness.useCase.execute(await reviewed(harness, { paths: ['new.adoc', 'copy.adoc'] }));

    expect(result.success).toBe(true);
    expect(harness.commandRunner.discardChangesCalls[0].input.paths).toEqual(['new.adoc', 'old.adoc', 'copy.adoc']);
  });

  test('a restore is refused when the file it replaces was edited since the review', async () => {
    const harness = await buildHarness();
    const input = await reviewed(harness, { fromCommit: COMMIT });
    harness.commandRunner.seedWorkingFile(PROJECT_ID, DISCARD_PATH, 'edited twice');
    await expectRefusedUntouched(harness, input);
  });

  test('a restore is not refused for a change to some other file, which it does not touch', async () => {
    const harness = await buildHarness();
    const input = await reviewed(harness, { fromCommit: COMMIT });
    seedPending(harness.commandRunner, [EDITED, { path: 'other.adoc', changeType: 'added', state: 'untracked' }]);

    const result = await harness.useCase.execute(input);

    expect(result.success).toBe(true);
  });

  test('a fingerprint reviewed for a restore does not confirm a discard, nor a restore from another commit', async () => {
    const harness = await buildHarness();
    const restore = await reviewed(harness, { fromCommit: COMMIT });
    await expectRefusedUntouched(harness, { ...restore, fromCommit: undefined });
    await expectRefusedUntouched(harness, { ...restore, fromCommit: 'b'.repeat(40) });
  });

  test('a restore must name exactly one file and a bare commit hash', async () => {
    const harness = await buildHarness();
    for (const input of [
      discardInput({ fromCommit: 'HEAD~1' }),
      discardInput({ fromCommit: COMMIT, paths: ['a.adoc', 'b.adoc'] }),
    ]) {
      const result = await harness.useCase.execute(input);
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
    }
    expect(harness.commandRunner.discardChangesCalls).toHaveLength(0);
  });

  test.each([
    '.git/HEAD',
    '.GIT/HEAD',
    '.collab/state.bin',
    'chapters/.git/config',
    './.git/HEAD',
    'chapters/../.git/HEAD',
    '.git//HEAD',
    '/.git/HEAD',
    '/etc/hosts',
    '../other/file.adoc',
    './chapters/intro.adoc',
  ])('neither previews nor performs a restore of %s, which is no file of the project', async (path) => {
    const harness = await buildHarness();

    const previewed = await harness.preview.execute({
      actorId: ACTOR_ID,
      projectId: PROJECT_ID,
      restore: { path, fromCommit: COMMIT },
    });
    const restored = await harness.useCase.execute(discardInput({ paths: [path], fromCommit: COMMIT }));

    for (const result of [previewed, restored]) {
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
    }
    expect(harness.commandRunner.discardChangesCalls).toHaveLength(0);
  });

  test('a restore of a file the commit does not have is refused, never turned into a deletion', async () => {
    const harness = await buildHarness();
    const input = await reviewed(harness, { fromCommit: COMMIT });
    harness.commandRunner.seedFileVersions(PROJECT_ID, { old: { kind: 'absent' }, new: { kind: 'absent' } });

    const previewed = await harness.preview.execute({
      actorId: ACTOR_ID,
      projectId: PROJECT_ID,
      restore: { path: DISCARD_PATH, fromCommit: COMMIT },
    });
    const restored = await harness.useCase.execute(input);

    for (const result of [previewed, restored]) {
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
    }
    expect(harness.commandRunner.discardChangesCalls).toHaveLength(0);
  });

  test('a restore whose commit cannot be read fails with that error', async () => {
    const harness = await buildHarness();
    const unreadable = new GitCommandFailedError('The file could not be read for a diff.');
    harness.commandRunner.seedFileVersionsFailure(PROJECT_ID, unreadable);

    const result = await harness.useCase.execute(discardInput({ fromCommit: COMMIT }));

    expect(result).toEqual({ success: false, error: unreadable });
    expect(harness.commandRunner.discardChangesCalls).toHaveLength(0);
  });
});

describe('PreviewDiscardUseCase', () => {
  const input = { actorId: ACTOR_ID, projectId: PROJECT_ID };

  test('lists every unstaged and untracked change by path, and leaves out staged-only, conflicted and nested-repository entries', async () => {
    const harness = await buildHarness();
    seedPending(harness.commandRunner, [
      { path: 'z.adoc', changeType: 'added', state: 'untracked' },
      { path: 'b.adoc', changeType: 'removed', state: 'unstaged' },
      { path: 'staged.adoc', changeType: 'modified', state: 'staged' },
      { path: 'clash.adoc', changeType: 'modified', state: 'conflicted' },
      { path: 'nested/', changeType: 'added', state: 'untracked' },
    ]);

    const result = await harness.preview.execute(input);

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value.changes).toEqual([
      { path: 'b.adoc', changeType: 'removed', untracked: false },
      { path: 'z.adoc', changeType: 'added', untracked: true },
    ]);
  });

  test('describes a file staged and then edited again relative to the last commit', async () => {
    const harness = await buildHarness();
    seedPending(harness.commandRunner, [
      { path: 'new.adoc', changeType: 'added', state: 'staged' },
      { path: 'new.adoc', changeType: 'modified', state: 'unstaged' },
      { path: 'moved.adoc', previousPath: 'origin.adoc', changeType: 'renamed', state: 'staged' },
      { path: 'moved.adoc', changeType: 'modified', state: 'unstaged' },
      { path: 'back.adoc', changeType: 'removed', state: 'staged' },
      { path: 'back.adoc', changeType: 'added', state: 'untracked' },
    ]);

    const result = await harness.preview.execute(input);

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value.changes).toEqual([
      { path: 'back.adoc', changeType: 'modified', untracked: false },
      { path: 'moved.adoc', previousPath: 'origin.adoc', changeType: 'renamed', untracked: false },
      { path: 'new.adoc', changeType: 'added', untracked: false },
    ]);
  });

  test('a restore lists only the uncommitted changes of the file it replaces', async () => {
    const harness = await buildHarness();
    seedPending(harness.commandRunner, [EDITED, { path: 'other.adoc', changeType: 'added', state: 'untracked' }]);

    const result = await harness.preview.execute({ ...input, restore: { path: DISCARD_PATH, fromCommit: COMMIT } });

    expect(result.success).toBe(true);
    if (result.success) expect(result.value.changes.map((change) => change.path)).toEqual([DISCARD_PATH]);
  });

  test('reads the working tree only after the pending live edits were landed', async () => {
    const harness = await buildHarness();
    await harness.preview.execute(input);
    expect(harness.flusher.flushedProjects).toEqual([PROJECT_ID]);
  });

  test('refuses to show a list that may be missing edits', async () => {
    const harness = await buildHarness();
    harness.flusher.failNext(new Error('timed out'));

    const result = await harness.preview.execute(input);

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ChangesNotSettledError);
    expect(harness.commandRunner.statusCalls).toHaveLength(0);
  });

  test('is refused to a viewer, without a repository, and for a commit that is not a hash', async () => {
    const asViewer = await buildHarness({ role: 'viewer' });
    const withoutRepository = await buildHarness({ connected: false });
    const asEditor = await buildHarness();
    const viewer = await asViewer.preview.execute(input);
    const disconnected = await withoutRepository.preview.execute(input);
    const expression = await asEditor.preview.execute({ ...input, restore: { path: 'a.adoc', fromCommit: 'HEAD~1' } });

    expect(viewer.success ? null : viewer.error).toBeInstanceOf(InsufficientRoleError);
    expect(disconnected.success ? null : disconnected.error).toBeInstanceOf(RepositoryNotConnectedError);
    expect(expression.success ? null : expression.error).toBeInstanceOf(ValidationError);
  });

  test('a working tree that cannot be read fails the preview', async () => {
    const harness = await buildHarness();
    harness.commandRunner.seedStatusFailure(PROJECT_ID, new GitCommandFailedError('no status'));

    const result = await harness.preview.execute(input);

    expect(result.success ? null : result.error).toBeInstanceOf(GitCommandFailedError);
  });
});

describe('DiscardChangesUseCase — once files have been touched', () => {
  test('a discard that does not reach the whole project stays running, and is finished from there', async () => {
    const harness = await buildHarness();
    harness.commandRunner.seedDiscardChanges(PROJECT_ID, CHANGE_SET);
    harness.reconciler.apply.mockRejectedValueOnce(new Error('the database is away'));

    const result = await harness.useCase.execute(await reviewed(harness));

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(LandingUnfinishedError);
    const operation = await harness.gitOperationRepo.findActiveOperation(PROJECT_ID);
    if (operation === null) throw new Error('expected the discard to be running still');
    expect(operation).toMatchObject({ kind: 'DISCARD', state: 'RUNNING' });
    expect(harness.commandRunner.discardChangesCalls[0].input.operationId).toEqual(operation.id);

    harness.commandRunner.seedInterrupted(PROJECT_ID, {
      success: true,
      value: { status: 'finished', headCommit: COMMIT, changes: CHANGE_SET },
    });
    expect(
      await harness.useCase.resume({ actorId: ACTOR_ID, projectId: PROJECT_ID, operationId: operation.id }),
    ).toMatchObject({ success: true, value: { restoredPaths: RESTORED_PATHS } });
    expect(harness.reconciler.apply).toHaveBeenLastCalledWith(PROJECT_ID, CHANGE_SET, 'discard', {
      resumed: true,
      settleForLess: undefined,
    });
    expect(harness.conflictStageStore.clearedOperationIds).toContainEqual(operation.id);
  });

  test('an interrupted discard that was taken back is landed as such and reported as not done', async () => {
    const harness = await buildHarness();
    const operation = await harness.gitOperationRepo.begin({ projectId: PROJECT_ID, kind: 'DISCARD', triggeredByUserId: ACTOR_ID });
    harness.commandRunner.seedInterrupted(PROJECT_ID, { success: true, value: { status: 'taken_back', changes: CHANGE_SET } });

    const result = await harness.useCase.resume({ actorId: ACTOR_ID, projectId: PROJECT_ID, operationId: operation.id });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).not.toBeInstanceOf(LandingUnfinishedError);
    expect(harness.reconciler.apply).toHaveBeenCalledWith(PROJECT_ID, CHANGE_SET, 'undo', expect.anything());
  });

  test('ends in a state that lets the next action start, whether it worked or git refused', async () => {
    const harness = await buildHarness();
    harness.commandRunner.seedDiscardChanges(PROJECT_ID, CHANGE_SET);
    await harness.useCase.execute(await reviewed(harness));
    expect(await harness.gitOperationRepo.findMostRecentByKind(PROJECT_ID, 'DISCARD')).toMatchObject({ state: 'SUCCEEDED' });

    harness.commandRunner.seedDiscardChangesFailure(PROJECT_ID, new GitCommandFailedError('index locked'));
    await harness.useCase.execute(await reviewed(harness));
    expect(await harness.gitOperationRepo.findActiveOperation(PROJECT_ID)).toBeNull();
  });
});
