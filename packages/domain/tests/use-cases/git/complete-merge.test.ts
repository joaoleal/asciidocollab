import { CompleteMergeUseCase } from '../../../src/use-cases/git/complete-merge';
import { InsufficientRoleError } from '../../../src/errors/git/insufficient-role';
import { NoConflictInProgressError } from '../../../src/errors/git/no-conflict-in-progress';
import { UnresolvedConflictsError } from '../../../src/errors/git/unresolved-conflicts';
import { LandingUnfinishedError } from '../../../src/errors/git/landing-unfinished';
import { GitCommandFailedError } from '../../../src/errors/git/git-command-failed';
import { ConflictsReopenedError } from '../../../src/errors/git/conflicts-reopened';
import { ChangesNotSettledError } from '../../../src/errors/git/changes-not-settled';
import { RepositoryNotConnectedError } from '../../../src/errors/git/repository-not-connected';
import { ProjectMember } from '../../../src/entities/project-member';
import { GitRepository } from '../../../src/entities/git-repository';
import { GitRepositoryId } from '../../../src/value-objects/ids/git-repository-id';
import { GitOperationId } from '../../../src/value-objects/ids/git-operation-id';
import { GitProvider } from '../../../src/value-objects/project/git-provider';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { UserId } from '../../../src/value-objects/ids/user-id';
import { Role } from '../../../src/value-objects/identity/role';
import { AUDIT_AUTHZ_DENIED, AUDIT_GIT_CONFLICTS_RESOLVED } from '../../../src/audit-actions';
import { buildGitDriftSummary } from '../../../src/types/git-drift-summary';
import type { GitMergeFileChange, GitResolveMergeOutcome } from '../../../src/ports/git/git-command-runner';
import type { FileChangeReconciler } from '../../../src/use-cases/git/pull-changes';
import { InMemoryProjectMemberRepository } from '../../ports/project/in-memory-project-member.repository';
import { InMemoryAuditLogRepository } from '../../ports/admin/in-memory-audit-log.repository';
import { InMemoryGitRepositoryRepository } from '../../ports/project/in-memory-git-repository.repository';
import { InMemoryGitCommandRunner } from '../../ports/git/in-memory-git-command-runner';
import { InMemoryGitOperationRepository } from '../../ports/git/in-memory-git-operation-repository';
import { InMemoryCollaborativeWritebackFlusher } from '../../ports/storage/in-memory-collaborative-writeback-flusher';
import { InMemoryConflictStageStore } from '../../ports/git/in-memory-conflict-stage-store';
import type { GitOperation } from '../../../src/entities/git-operation';
import type { GitOperationTransitionTarget } from '../../../src/ports/git/git-operation-repository';
import { IllegalGitOperationTransitionError } from '../../../src/errors/git/illegal-git-operation-transition';
import type { Result } from '../../../src/types/result';
import { COMMIT_AUTHOR, seedCommitAuthor } from './commit-author-fixture';

/** Operation repository that refuses to claim the awaiting operation back into RUNNING. */
class UnclaimableGitOperationRepository extends InMemoryGitOperationRepository {
  async transition(
    operationId: GitOperationId,
    toState: GitOperationTransitionTarget,
  ): Promise<Result<GitOperation, IllegalGitOperationTransitionError>> {
    if (toState === 'RUNNING') {
      return { success: false, error: new IllegalGitOperationTransitionError('AWAITING_CONFLICT', toState) };
    }
    return super.transition(operationId, toState);
  }
}

const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440000');
const ACTOR_ID = UserId.create('550e8400-e29b-41d4-a716-446655440001');
const REPO_ID = GitRepositoryId.create('550e8400-e29b-41d4-a716-446655440099');
const REMOTE_URL = 'https://github.com/example/repo.git';
const CURRENT_BRANCH = 'main';
const CONFLICT_PATH = 'chapters/intro.adoc';
const OTHER_PATH = 'chapters/outro.adoc';
const RESOLVED_HEAD = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';

const RESOLVED_CHANGES: readonly GitMergeFileChange[] = [
  { type: 'modified', path: CONFLICT_PATH, content: Buffer.from('resolved text'), mimeType: 'text/asciidoc' },
];
const RESOLVED_OUTCOME: GitResolveMergeOutcome = {
  status: 'resolved',
  headCommit: RESOLVED_HEAD,
  branch: CURRENT_BRANCH,
  changes: RESOLVED_CHANGES,
};

function makeReconciler(): FileChangeReconciler & { apply: jest.Mock } {
  return {
    apply: jest.fn().mockResolvedValue({ success: true, value: { changedPaths: [CONFLICT_PATH], anomalies: [] } }),
  };
}

interface Harness {
  useCase: CompleteMergeUseCase;
  gitOperationRepo: InMemoryGitOperationRepository;
  gitRepositoryRepo: InMemoryGitRepositoryRepository;
  commandRunner: InMemoryGitCommandRunner;
  conflictStageStore: InMemoryConflictStageStore;
  auditRepo: InMemoryAuditLogRepository;
  reconciler: FileChangeReconciler & { apply: jest.Mock };
  flusher: InMemoryCollaborativeWritebackFlusher;
  operationId: GitOperationId;
}

interface HarnessOptions {
  author?: Parameters<typeof seedCommitAuthor>[1];
  role?: string | null;
  connected?: boolean;
  kind?: 'PULL' | 'BRANCH_SWITCH';
  /** When false, no operation is enqueued/transitioned at all. */
  awaitingConflict?: boolean;
  /** When false, the second conflict is left unresolved. */
  allResolved?: boolean;
  /** The remote head preserved on the CONFLICTED row; null when none was recorded at detection. */
  remoteHead?: string | null;
  /** Substitute operation repository, for exercising a refused transition. */
  gitOperationRepo?: InMemoryGitOperationRepository;
  // Observes the moment pending edits are landed.
  onFlush?: (commandRunner: InMemoryGitCommandRunner) => void;
}

async function buildHarness(options: HarnessOptions = {}): Promise<Harness> {
  const {
    author = {},
    role = 'editor',
    connected = true,
    kind = 'PULL',
    awaitingConflict = true,
    allResolved = true,
    remoteHead = 'previous-head-commit-hash',
    gitOperationRepo = new InMemoryGitOperationRepository(),
    onFlush,
  } = options;

  const memberRepo = new InMemoryProjectMemberRepository();
  if (role) {
    await memberRepo.addMember(new ProjectMember(PROJECT_ID, ACTOR_ID, Role.create(role)));
  }
  const auditRepo = new InMemoryAuditLogRepository();
  const gitRepositoryRepo = new InMemoryGitRepositoryRepository();
  const commandRunner = new InMemoryGitCommandRunner();
  const conflictStageStore = new InMemoryConflictStageStore();
  const reconciler = makeReconciler();
  const flusher = new InMemoryCollaborativeWritebackFlusher(onFlush ? () => onFlush(commandRunner) : undefined);

  if (connected) {
    await gitRepositoryRepo.save(
      new GitRepository(
        REPO_ID,
        PROJECT_ID,
        GitProvider.create('github'),
        REMOTE_URL,
        PROJECT_ID.value,
        CURRENT_BRANCH,
        'CONFLICTED',
        'main',
        remoteHead,
        new Date('2024-01-01T00:00:00.000Z'),
        new Date('2024-01-01T00:00:00.000Z'),
        ACTOR_ID,
      ),
    );
  }

  let operationId = GitOperationId.create('550e8400-e29b-41d4-a716-446655440099');
  if (awaitingConflict) {
    const enqueued = await gitOperationRepo.enqueue({ projectId: PROJECT_ID, kind, triggeredByUserId: ACTOR_ID });
    operationId = enqueued.id;
    await gitOperationRepo.claimNextQueued(30_000);
    await gitOperationRepo.transition(operationId, 'AWAITING_CONFLICT');
    await gitOperationRepo.createConflict({ operationId, path: CONFLICT_PATH });
    await gitOperationRepo.createConflict({ operationId, path: OTHER_PATH });
    await gitOperationRepo.resolveConflict(operationId, CONFLICT_PATH, 'ours');
    if (allResolved) {
      await gitOperationRepo.resolveConflict(operationId, OTHER_PATH, 'theirs');
    }
  }

  const { userRepo, editorPreferencesRepo } = await seedCommitAuthor(ACTOR_ID, author);

  const useCase = new CompleteMergeUseCase(
    memberRepo,
    auditRepo,
    gitRepositoryRepo,
    gitOperationRepo,
    commandRunner,
    reconciler,
    userRepo,
    editorPreferencesRepo,
    flusher,
  );

  return {
    useCase,
    gitOperationRepo,
    gitRepositoryRepo,
    commandRunner,
    conflictStageStore,
    auditRepo,
    reconciler,
    flusher,
    operationId,
  };
}

function completeInput() {
  return { actorId: ACTOR_ID, projectId: PROJECT_ID };
}

describe('CompleteMergeUseCase', () => {
  test('a fully-resolved PULL re-runs the merge with every resolution, reconciles, and succeeds', async () => {
    const harness = await buildHarness();
    harness.commandRunner.seedResolveMerge(PROJECT_ID, RESOLVED_OUTCOME);
    // A pre-operation undo snapshot was recorded when the conflicted pull ran. Completing must RETAIN
    // it (Phase 4 retention), so the completed resolution stays undoable via undo's clean-succeeded case.
    harness.conflictStageStore.seedSnapshot(harness.operationId, { preOpHead: 'pre-op-head-commit', branch: CURRENT_BRANCH });

    const result = await harness.useCase.execute(completeInput());

    expect(result).toEqual({
      success: true,
      value: { status: 'resolved', operationId: harness.operationId, headCommit: RESOLVED_HEAD },
    });

    expect(harness.commandRunner.resolveMergeCalls).toHaveLength(1);
    const call = harness.commandRunner.resolveMergeCalls[0];
    expect(call.input.branch).toBe(CURRENT_BRANCH);
    expect(call.input.operationId).toBe(harness.operationId);
    expect(call.input.author).toEqual(COMMIT_AUTHOR);
    const sortedResolutions = call.input.resolutions.toSorted((a, b) => a.path.localeCompare(b.path));
    expect(sortedResolutions).toEqual([
      { path: CONFLICT_PATH, resolution: 'ours' },
      { path: OTHER_PATH, resolution: 'theirs' },
    ]);

    expect(harness.reconciler.apply).toHaveBeenCalledWith(PROJECT_ID, RESOLVED_CHANGES, 'conflict-resolution');

    const operation = await harness.gitOperationRepo.findById(harness.operationId);
    expect(operation?.state).toBe('SUCCEEDED');
    expect(await harness.gitOperationRepo.listConflicts(harness.operationId)).toHaveLength(0);
    // The undo snapshot is DELIBERATELY retained on success — never cleared — so the completed
    // resolution remains undoable (a later content op's prune/sweep removes it, keeping one per project).
    expect(harness.conflictStageStore.clearedOperationIds).not.toContainEqual(harness.operationId);
    const retainedSnapshot = await harness.conflictStageStore.readSnapshot(harness.operationId);
    expect(retainedSnapshot).toEqual({ success: true, value: { preOpHead: 'pre-op-head-commit', branch: CURRENT_BRANCH } });

    const saved = await harness.gitRepositoryRepo.findByProjectId(PROJECT_ID);
    // The resolving merge commit is a local commit the remote lacks, so the branch is AHEAD — not
    // UP_TO_DATE — and the observed remote head stays the one fetched when the conflict was detected
    // (preserved on the CONFLICTED row), never the local resolving commit.
    expect(saved?.syncStatus).toBe('AHEAD');
    expect(saved?.lastKnownRemoteHead).toBe('previous-head-commit-hash');

    const audits = await harness.auditRepo.findByProjectId(PROJECT_ID);
    expect(audits.some((entry) => entry.action === AUDIT_GIT_CONFLICTS_RESOLVED)).toBe(true);
  });

  test('a PULL completed with no recorded remote head leaves lastKnownRemoteHead null, never the local resolving commit', async () => {
    const harness = await buildHarness({ remoteHead: null });
    harness.commandRunner.seedResolveMerge(PROJECT_ID, RESOLVED_OUTCOME);

    const result = await harness.useCase.execute(completeInput());

    expect(result.success).toBe(true);

    const saved = await harness.gitRepositoryRepo.findByProjectId(PROJECT_ID);
    // The local resolving commit is one the remote lacks, so it must never be written as the
    // observed remote head. With none recorded at detection, the field stays null (not RESOLVED_HEAD).
    expect(saved?.lastKnownRemoteHead).toBeNull();
    expect(saved?.lastKnownRemoteHead).not.toBe(RESOLVED_HEAD);
    expect(saved?.syncStatus).toBe('AHEAD');
  });

  test('folds reconciler drift into the completion audit metadata', async () => {
    const harness = await buildHarness();
    const anomalies = [
      { path: 'docs', kind: 'content_dropped_folder_occupies_path', applied: false, message: 'dropped' },
    ];
    harness.reconciler.apply.mockResolvedValue({ success: true, value: { changedPaths: [CONFLICT_PATH], anomalies } });

    await harness.useCase.execute(completeInput());

    const audits = await harness.auditRepo.findByProjectId(PROJECT_ID);
    const entry = audits.find((audit) => audit.action === AUDIT_GIT_CONFLICTS_RESOLVED);
    expect(entry).toBeDefined();
    expect(entry!.metadata).toMatchObject({ kind: 'PULL', total: 1, droppedCount: 1 });
  });

  test('persists a drift summary on the SUCCEEDED row when a resolved landing dropped content, matching buildGitDriftSummary', async () => {
    const harness = await buildHarness();
    harness.commandRunner.seedResolveMerge(PROJECT_ID, RESOLVED_OUTCOME);
    const anomalies = [
      { path: 'docs', kind: 'content_dropped_folder_occupies_path', applied: false, message: 'dropped' },
    ];
    harness.reconciler.apply.mockResolvedValue({ success: true, value: { changedPaths: [CONFLICT_PATH], anomalies } });

    const result = await harness.useCase.execute(completeInput());
    expect(result.success).toBe(true);

    // The conflict-resolution success path must persist the SAME summary a clean pull records, so the
    // polling client warns the user that a pulled change was dropped.
    const operation = await harness.gitOperationRepo.findById(harness.operationId);
    expect(operation?.state).toBe('SUCCEEDED');
    expect(operation?.driftSummary).toEqual(buildGitDriftSummary(anomalies));
    expect(operation?.driftSummary?.total).toBe(1);
    expect(operation?.driftSummary?.droppedCount).toBe(1);
  });

  test('leaves the SUCCEEDED row drift summary null when the resolved landing was clean', async () => {
    const harness = await buildHarness();
    harness.commandRunner.seedResolveMerge(PROJECT_ID, RESOLVED_OUTCOME);
    // The default reconciler returns no anomalies — a clean landing, consistent with the clean pull path.

    const result = await harness.useCase.execute(completeInput());
    expect(result.success).toBe(true);

    const operation = await harness.gitOperationRepo.findById(harness.operationId);
    expect(operation?.state).toBe('SUCCEEDED');
    expect(operation?.driftSummary).toBeNull();
  });

  test('any unresolved conflict refuses with UnresolvedConflictsError and changes nothing', async () => {
    const harness = await buildHarness({ allResolved: false });

    const result = await harness.useCase.execute(completeInput());

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(UnresolvedConflictsError);

    expect(harness.commandRunner.resolveMergeCalls).toHaveLength(0);
    const operation = await harness.gitOperationRepo.findById(harness.operationId);
    expect(operation?.state).toBe('AWAITING_CONFLICT');
    expect(await harness.gitOperationRepo.listConflicts(harness.operationId)).toHaveLength(2);
  });

  test.each(['PULL', 'BRANCH_SWITCH'] as const)(
    'a %s whose files changed since they were resolved asks about them again and lands nothing',
    async (kind) => {
      const harness = await buildHarness({ kind });
      const reopened: GitResolveMergeOutcome = {
        status: 'stillConflicted',
        conflicts: [
          { path: CONFLICT_PATH, isBinary: false },
          { path: 'new.png', isBinary: true },
        ],
      };
      harness.commandRunner.seedResolveMerge(PROJECT_ID, reopened);
      harness.commandRunner.seedResolveSwitch(PROJECT_ID, { success: true, value: reopened });

      const result = await harness.useCase.execute(completeInput());

      expect(!result.success && result.error).toBeInstanceOf(ConflictsReopenedError);
      expect(harness.reconciler.apply).not.toHaveBeenCalled();
      const operation = await harness.gitOperationRepo.findById(harness.operationId);
      expect(operation?.state).toBe('AWAITING_CONFLICT');
      const conflicts = await harness.gitOperationRepo.listConflicts(harness.operationId);
      // The changed file lost its answer, the untouched one kept it, and the new collision is listed too.
      expect(conflicts.map(({ path, resolved, resolution, isBinary }) => ({ path, resolved, resolution, isBinary }))).toEqual([
        { path: CONFLICT_PATH, resolved: false, resolution: null, isBinary: false },
        { path: OTHER_PATH, resolved: true, resolution: 'theirs', isBinary: false },
        { path: 'new.png', resolved: false, resolution: null, isBinary: true },
      ]);
    },
  );

  test('lands pending edits before anything is completed', async () => {
    const harness = await buildHarness({
      onFlush: (commandRunner) => expect(commandRunner.resolveMergeCalls).toHaveLength(0),
    });

    expect(await harness.useCase.execute(completeInput())).toMatchObject({ success: true });

    expect(harness.flusher.flushedProjects).toEqual([PROJECT_ID]);
    expect(harness.flusher.forRunningGitAction).toEqual([true]);
    expect(harness.commandRunner.resolveMergeCalls).toHaveLength(1);
  });

  test('refuses, staying open, when pending edits can not be landed first', async () => {
    const harness = await buildHarness();
    harness.flusher.failNext(new Error('unreachable'));

    const result = await harness.useCase.execute(completeInput());

    expect(!result.success && result.error).toBeInstanceOf(ChangesNotSettledError);
    expect(harness.commandRunner.resolveMergeCalls).toHaveLength(0);
    const operation = await harness.gitOperationRepo.findById(harness.operationId);
    expect(operation?.state).toBe('AWAITING_CONFLICT');
  });

  test('a resolveMerge command failure reverts to AWAITING_CONFLICT and lands nothing', async () => {
    const harness = await buildHarness();
    harness.commandRunner.seedResolveMergeFailure(PROJECT_ID, new GitCommandFailedError('merge failed'));

    const result = await harness.useCase.execute(completeInput());

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(GitCommandFailedError);
    expect(harness.reconciler.apply).not.toHaveBeenCalled();
    const operation = await harness.gitOperationRepo.findById(harness.operationId);
    expect(operation?.state).toBe('AWAITING_CONFLICT');
  });

  test('a reconciler failure leaves the operation running, for the worker to finish what git has done', async () => {
    const harness = await buildHarness();
    harness.commandRunner.seedResolveMerge(PROJECT_ID, RESOLVED_OUTCOME);
    harness.reconciler.apply.mockResolvedValue({
      success: false,
      error: new GitCommandFailedError('could not land changes'),
    });

    const result = await harness.useCase.execute(completeInput());

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(LandingUnfinishedError);
    const operation = await harness.gitOperationRepo.findById(harness.operationId);
    expect(operation?.state).toBe('RUNNING');
    const saved = await harness.gitRepositoryRepo.findByProjectId(PROJECT_ID);
    expect(saved?.syncStatus).toBe('CONFLICTED');
  });

  test('a completed switch lands everything that changed and moves the project to the target branch', async () => {
    const harness = await buildHarness({ kind: 'BRANCH_SWITCH' });
    const changes: readonly GitMergeFileChange[] = [
      ...RESOLVED_CHANGES,
      { type: 'removed', path: 'not-in-conflict.adoc' },
    ];
    harness.commandRunner.seedResolveSwitch(PROJECT_ID, {
      success: true,
      value: { status: 'resolved', headCommit: RESOLVED_HEAD, branch: 'feature', changes },
    });

    const result = await harness.useCase.execute(completeInput());

    expect(result).toMatchObject({ success: true, value: { headCommit: RESOLVED_HEAD } });
    expect(harness.commandRunner.resolveMergeCalls).toHaveLength(0);
    expect(harness.commandRunner.resolveSwitchCalls.map((call) => call.input)).toEqual([
      {
        operationId: harness.operationId,
        resolutions: [
          { path: CONFLICT_PATH, resolution: 'ours' },
          { path: OTHER_PATH, resolution: 'theirs' },
        ],
      },
    ]);
    expect(harness.reconciler.apply).toHaveBeenCalledWith(PROJECT_ID, changes, 'conflict-resolution');
    const operation = await harness.gitOperationRepo.findById(harness.operationId);
    expect(operation?.state).toBe('SUCCEEDED');
    const saved = await harness.gitRepositoryRepo.findByProjectId(PROJECT_ID);
    // As after a clean switch: the remote head recorded belonged to the branch that was left.
    expect(saved).toMatchObject({ currentBranch: 'feature', syncStatus: 'UP_TO_DATE', lastKnownRemoteHead: null });
  });

  test('a project with no connected repository refuses with RepositoryNotConnectedError', async () => {
    const harness = await buildHarness({ connected: false });

    const result = await harness.useCase.execute(completeInput());

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(RepositoryNotConnectedError);
  });

  test('no active operation at all refuses with NoConflictInProgressError', async () => {
    const harness = await buildHarness({ awaitingConflict: false });

    const result = await harness.useCase.execute(completeInput());

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(NoConflictInProgressError);
  });

  test('a non-editor is denied with InsufficientRoleError, the denial is audited, and nothing is touched', async () => {
    const harness = await buildHarness({ role: 'viewer' });

    const result = await harness.useCase.execute(completeInput());

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(InsufficientRoleError);
    expect(harness.commandRunner.resolveMergeCalls).toHaveLength(0);
    const audited = await harness.auditRepo.findAll();
    expect(audited.some((entry) => entry.action === AUDIT_AUTHZ_DENIED)).toBe(true);
    const operation = await harness.gitOperationRepo.findById(harness.operationId);
    expect(operation?.state).toBe('AWAITING_CONFLICT');
  });

  test('a re-run merge that fast-forwarded onto the observed remote head leaves the project UP_TO_DATE', async () => {
    const harness = await buildHarness({ remoteHead: RESOLVED_HEAD });
    harness.commandRunner.seedResolveMerge(PROJECT_ID, RESOLVED_OUTCOME);

    const result = await harness.useCase.execute(completeInput());

    expect(result.success).toBe(true);
    const saved = await harness.gitRepositoryRepo.findByProjectId(PROJECT_ID);
    // The resolving commit IS the observed remote head, so there is nothing local left to push.
    expect(saved?.syncStatus).toBe('UP_TO_DATE');
    expect(saved?.lastKnownRemoteHead).toBe(RESOLVED_HEAD);
  });

  test('a refused claim back into RUNNING leaves the awaiting operation untouched and lands nothing', async () => {
    const harness = await buildHarness({ gitOperationRepo: new UnclaimableGitOperationRepository() });
    harness.commandRunner.seedResolveMerge(PROJECT_ID, RESOLVED_OUTCOME);

    const result = await harness.useCase.execute(completeInput());

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(IllegalGitOperationTransitionError);
    expect(harness.commandRunner.resolveMergeCalls).toHaveLength(0);
    expect(harness.reconciler.apply).not.toHaveBeenCalled();
    const operation = await harness.gitOperationRepo.findById(harness.operationId);
    expect(operation?.state).toBe('AWAITING_CONFLICT');
  });

  test('keeps the conflict open for another try when the completing user cannot be found', async () => {
    const harness = await buildHarness({ author: { known: false } });

    const result = await harness.useCase.execute(completeInput());

    expect(!result.success && result.error).toBeInstanceOf(GitCommandFailedError);
    expect(harness.commandRunner.resolveMergeCalls).toHaveLength(0);
    const operation = await harness.gitOperationRepo.findById(harness.operationId);
    expect(operation?.state).toBe('AWAITING_CONFLICT');
  });

  test('a switch that can not be completed in git stays open and lands nothing', async () => {
    const harness = await buildHarness({ kind: 'BRANCH_SWITCH' });
    harness.commandRunner.seedResolveSwitch(PROJECT_ID, {
      success: false,
      error: new GitCommandFailedError('disk full'),
    });

    expect(await harness.useCase.execute(completeInput())).toMatchObject({ success: false });

    expect(harness.reconciler.apply).not.toHaveBeenCalled();
    const operation = await harness.gitOperationRepo.findById(harness.operationId);
    expect(operation?.state).toBe('AWAITING_CONFLICT');
  });
});
