import { randomUUID } from 'crypto';
import {
  AuthenticationFailedError,
  GitCommandFailedError,
  GitOperation,
  GitOperationId,
  GitProvider,
  GitRepository,
  GitRepositoryId,
  ProjectId,
  ProjectMember,
  Role,
  RemoteHostNotAllowedError,
  RemoteRequiresHttpsError,
  RepositoryHasReservedNamesError,
  RepositoryUnreachableError,
  UserId,
} from '@asciidocollab/domain';
import type { DomainError, FileChangeReconciler, GitChangeReconcileResult, GitMergeFileChange, GitReconcileAnomaly, Logger, Result } from '@asciidocollab/domain';
import {
  createPullHandler,
  PULL_CREDENTIAL_NOT_FOUND_ERROR_CODE,
  PULL_FAILED_ERROR_CODE,
  PULL_REPOSITORY_NOT_FOUND_ERROR_CODE,
} from '../../src/dispatch/pull-handler.js';
import { InMemoryProjectMemberRepository } from '../helpers/in-memory-project-member-repository.js';
import { InMemoryGitRepositoryRepository } from '../helpers/in-memory-git-repository-repository.js';
import { InMemoryGitCommandRunner } from '../helpers/in-memory-git-command-runner.js';
import { InMemoryAuditLogRepository } from '../helpers/in-memory-audit-log-repository.js';
import { InMemoryGitOperationRepository } from '../helpers/in-memory-git-operation-repository.js';
import { InMemoryFileNodeRepository } from '../helpers/in-memory-file-node-repository.js';
import { InMemoryDocumentRepository } from '../helpers/in-memory-document-repository.js';
import { InMemoryCollaborationSessionRepository } from '../helpers/in-memory-collaboration-session-repository.js';
import { FakePushCredentialSource } from '../helpers/fake-push-credential-source.js';
import { commitAuthorRepositories } from '../helpers/commit-author.js';

const ACTOR_ID = UserId.create('550e8400-e29b-41d4-a716-446655440001');
const REMOTE_URL = 'https://github.com/example/handbook.git';
const CURRENT_BRANCH = 'main';
const TOKEN = 'ghp_abcdefghijklmnopqrstuvwxyz1234567890';

/** The provider a seeded repository link records, and the account username stored with its token (if any). */
interface SeededCredential {
  readonly provider: string;
  readonly accountUsername?: string;
}

/** The default seed: a GitHub token, which identifies its account by itself. */
const GITHUB_CREDENTIAL: SeededCredential = { provider: 'github' };

/** A Bitbucket Data Center personal token, stored with the account it belongs to. */
const DATA_CENTER_CREDENTIAL: SeededCredential = { provider: 'bitbucket-datacenter', accountUsername: 'jsmith' };
const REMOTE_HEAD = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';

/** A spying fake for the domain `Logger` port: records every call so a test can assert on it. */
class SpyLogger implements Logger {
  readonly warnings: Array<{ message: string; meta?: Record<string, unknown> }> = [];

  warn(message: string, meta?: Record<string, unknown>): void {
    this.warnings.push({ message, meta });
  }
}

/**
 * A structural `FileChangeReconciler` test double: always lands the merge cleanly, recording every
 * call it received so a test can assert the handler wired it through. The reconciler's own landing
 * logic is `GitChangeReconciler`'s concern, already covered where that class is built — this stub
 * exists only so the handler test can stay focused on outcome mapping.
 */
class StubReconciler implements FileChangeReconciler {
  readonly calls: Array<{ projectId: ProjectId; changes: readonly GitMergeFileChange[] }> = [];
  /** Anomalies the next apply reports back, so a test can exercise the drift-summary path. */
  anomaliesToReturn: readonly GitReconcileAnomaly[] = [];
  /** What every apply fails with, as when the database or the collaboration server is away; none when null. */
  failure: DomainError | null = null;

  async apply(
    projectId: ProjectId,
    changes: readonly GitMergeFileChange[],
  ): Promise<Result<GitChangeReconcileResult, DomainError>> {
    this.calls.push({ projectId, changes });
    if (this.failure !== null) return { success: false, error: this.failure };
    return {
      success: true,
      value: {
        changedPaths: changes.map((change) => ('path' in change ? change.path : change.toPath)),
        anomalies: this.anomaliesToReturn,
      },
    };
  }
}

function buildHarness() {
  const projectMemberRepository = new InMemoryProjectMemberRepository();
  const gitRepositoryRepository = new InMemoryGitRepositoryRepository();
  const gitOperationRepository = new InMemoryGitOperationRepository();
  const commandRunner = new InMemoryGitCommandRunner();
  const auditLogRepository = new InMemoryAuditLogRepository();
  const fileNodeRepository = new InMemoryFileNodeRepository();
  const documentRepository = new InMemoryDocumentRepository();
  const collaborationSessionRepository = new InMemoryCollaborationSessionRepository();
  const collaborativeContentReader = {
    readContent: async () => {
      throw new Error('not used by these tests: no active collaboration session is ever seeded');
    },
  };
  const reconciler = new StubReconciler();
  const credentialSource = new FakePushCredentialSource();
  const logger = new SpyLogger();

  const handler = createPullHandler({
    ...commitAuthorRepositories(),
    projectMemberRepository,
    auditLogRepository,
    gitRepositoryRepository,
    gitOperationRepository,
    commandRunner,
    fileNodeRepository,
    documentRepository,
    collaborativeContentReader,
    collaborationSessionRepository,
    reconciler,
    credentialSource,
    logger,
  });

  return {
    handler,
    projectMemberRepository,
    gitRepositoryRepository,
    commandRunner,
    auditLogRepository,
    reconciler,
    credentialSource,
    logger,
  };
}

/** Builds the `GitOperation` the run loop would have claimed for an enqueued pull. */
function buildPullOperation(projectId: ProjectId): GitOperation {
  return new GitOperation(GitOperationId.create(randomUUID()), projectId, 'PULL', 'RUNNING', ACTOR_ID, null);
}

/**
 * Seeds the fakes with exactly what a prior CONNECT already put in place before the route enqueued a
 * PULL operation: a connected `GitRepository` link, an editor membership, and a decryptable stored
 * credential.
 */
async function seedPendingPull(
  harness: ReturnType<typeof buildHarness>,
  projectId: ProjectId,
  credential: SeededCredential = GITHUB_CREDENTIAL,
): Promise<void> {
  await harness.projectMemberRepository.addMember(new ProjectMember(projectId, ACTOR_ID, Role.create('editor')));
  await harness.gitRepositoryRepository.save(
    new GitRepository(
      GitRepositoryId.create(randomUUID()),
      projectId,
      GitProvider.create(credential.provider),
      REMOTE_URL,
      projectId.value,
      CURRENT_BRANCH,
      'UP_TO_DATE',
      'main',
      'previous-remote-head-commit-hash',
      null,
      new Date('2024-01-01T00:00:00.000Z'),
      ACTOR_ID,
    ),
  );
  harness.credentialSource.seed(projectId, TOKEN, credential.accountUsername);
}

describe('createPullHandler', () => {
  test('fetches from Bitbucket Data Center as the account the stored personal token belongs to', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedPendingPull(harness, projectId, DATA_CENTER_CREDENTIAL);
    harness.commandRunner.seedFetch(projectId, { remoteHead: REMOTE_HEAD });
    harness.commandRunner.seedMerge(projectId, { status: 'merged', headCommit: REMOTE_HEAD, changes: [] });

    await harness.handler(buildPullOperation(projectId));

    expect(harness.commandRunner.fetchCalls.map((call) => call.input.username)).toEqual(['jsmith']);
  });

  test('a clean merge succeeds and lands the change-set through the reconciler', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedPendingPull(harness, projectId);
    harness.commandRunner.seedFetch(projectId, { remoteHead: REMOTE_HEAD });
    harness.commandRunner.seedMerge(projectId, {
      status: 'merged',
      headCommit: REMOTE_HEAD,
      changes: [{ type: 'added', path: 'docs/new-page.adoc', content: Buffer.from('content'), mimeType: 'text/asciidoc' }],
    });

    const outcome = await harness.handler(buildPullOperation(projectId));

    expect(outcome).toEqual({ kind: 'succeeded' });
    expect(harness.reconciler.calls).toHaveLength(1);
  });

  test('a clean merge whose reconcile hit drift carries a drift summary on the succeeded outcome', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedPendingPull(harness, projectId);
    harness.commandRunner.seedFetch(projectId, { remoteHead: REMOTE_HEAD });
    harness.commandRunner.seedMerge(projectId, {
      status: 'merged',
      headCommit: REMOTE_HEAD,
      changes: [{ type: 'modified', path: 'docs', content: Buffer.from('content'), mimeType: 'text/asciidoc' }],
    });
    harness.reconciler.anomaliesToReturn = [
      { path: 'docs', kind: 'content_dropped_folder_occupies_path', applied: false, message: 'dropped' },
      { path: 'ghost.adoc', kind: 'modified_missing_node', applied: true, message: 'created' },
    ];

    const outcome = await harness.handler(buildPullOperation(projectId));

    expect(outcome).toEqual({
      kind: 'succeeded',
      driftSummary: {
        total: 2,
        droppedCount: 1,
        anomalies: [
          { path: 'docs', kind: 'content_dropped_folder_occupies_path', applied: false },
          { path: 'ghost.adoc', kind: 'modified_missing_node', applied: true },
        ],
      },
    });
  });

  test('fetch is invoked once for a clean merge', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedPendingPull(harness, projectId);
    harness.commandRunner.seedFetch(projectId, { remoteHead: REMOTE_HEAD });
    harness.commandRunner.seedMerge(projectId, {
      status: 'merged',
      headCommit: REMOTE_HEAD,
      changes: [{ type: 'added', path: 'docs/new-page.adoc', content: Buffer.from('content'), mimeType: 'text/asciidoc' }],
    });

    await harness.handler(buildPullOperation(projectId));

    expect(harness.commandRunner.fetchCalls).toEqual([
      { projectId, input: { remoteUrl: REMOTE_URL, token: TOKEN, username: 'x-access-token', branch: CURRENT_BRANCH } },
    ]);

    const saved = await harness.gitRepositoryRepository.findByProjectId(projectId);
    expect(saved?.lastKnownRemoteHead).toBe(REMOTE_HEAD);
    expect(saved?.syncStatus).toBe('UP_TO_DATE');
  });

  test('a conflicted merge reports awaitingConflict, not a failure', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedPendingPull(harness, projectId);
    harness.commandRunner.seedFetch(projectId, { remoteHead: REMOTE_HEAD });
    harness.commandRunner.seedMerge(projectId, {
      status: 'conflicted',
      conflicts: [{ path: 'docs/shared-page.adoc', isBinary: false }],
    });

    const outcome = await harness.handler(buildPullOperation(projectId));

    expect(outcome).toEqual({ kind: 'awaitingConflict' });
    expect(harness.reconciler.calls).toHaveLength(0);
  });

  test('missing GitRepository row fails without throwing, and never attempts a fetch', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    // No seedPendingPull call: the GitRepository row a route/prior CONNECT should have created is absent.

    const outcome = await harness.handler(buildPullOperation(projectId));

    expect(outcome).toEqual({ kind: 'failed', errorCode: PULL_REPOSITORY_NOT_FOUND_ERROR_CODE });
    expect(harness.commandRunner.fetchCalls).toHaveLength(0);
  });

  test('missing stored credential fails without throwing, and never attempts a fetch', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await harness.projectMemberRepository.addMember(new ProjectMember(projectId, ACTOR_ID, Role.create('editor')));
    await harness.gitRepositoryRepository.save(
      new GitRepository(
        GitRepositoryId.create(randomUUID()),
        projectId,
        GitProvider.create('github'),
        REMOTE_URL,
        projectId.value,
        CURRENT_BRANCH,
        'UP_TO_DATE',
        'main',
        'previous-remote-head-commit-hash',
        null,
        new Date('2024-01-01T00:00:00.000Z'),
        ACTOR_ID,
      ),
    );
    // No credentialSource.seed call: the stored credential a route should have written is absent.

    const outcome = await harness.handler(buildPullOperation(projectId));

    expect(outcome).toEqual({ kind: 'failed', errorCode: PULL_CREDENTIAL_NOT_FOUND_ERROR_CODE });
    expect(harness.commandRunner.fetchCalls).toHaveLength(0);
  });

  test('an unreachable remote fails the fetch with the mapped safe code', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedPendingPull(harness, projectId);
    harness.commandRunner.seedFetchFailure(projectId, new RepositoryUnreachableError());

    const outcome = await harness.handler(buildPullOperation(projectId));

    expect(outcome).toEqual({ kind: 'failed', errorCode: 'repository_unreachable' });
  });

  test.each([
    [new RemoteHostNotAllowedError(), 'remote_host_not_allowed'],
    [new RemoteRequiresHttpsError(), 'remote_requires_https'],
  ])('says which rule of the server refused the remote: %p', async (refusal, errorCode) => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedPendingPull(harness, projectId);
    harness.commandRunner.seedFetchFailure(projectId, refusal);

    expect(await harness.handler(buildPullOperation(projectId))).toEqual({ kind: 'failed', errorCode });
  });

  test('a remote holding a name reserved for the platform fails with the code that says so', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedPendingPull(harness, projectId);
    harness.commandRunner.seedFetchFailure(projectId, new RepositoryHasReservedNamesError(['docs/.git']));

    const outcome = await harness.handler(buildPullOperation(projectId));

    expect(outcome).toEqual({ kind: 'failed', errorCode: 'repository_has_reserved_names' });
  });

  test('a rejected credential fails the fetch with the mapped safe code', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedPendingPull(harness, projectId);
    harness.commandRunner.seedFetchFailure(projectId, new AuthenticationFailedError());

    const outcome = await harness.handler(buildPullOperation(projectId));

    expect(outcome).toEqual({ kind: 'failed', errorCode: 'authentication_failed' });
  });

  test('a generic fetch failure falls back to the stable failure code', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedPendingPull(harness, projectId);
    harness.commandRunner.seedFetchFailure(projectId, new GitCommandFailedError('fetch failed'));

    const outcome = await harness.handler(buildPullOperation(projectId));

    expect(outcome).toEqual({ kind: 'failed', errorCode: PULL_FAILED_ERROR_CODE });
  });

  test('a generic merge failure falls back to the stable failure code', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedPendingPull(harness, projectId);
    harness.commandRunner.seedFetch(projectId, { remoteHead: REMOTE_HEAD });
    harness.commandRunner.seedMergeFailure(projectId, new GitCommandFailedError('merge failed'));

    const outcome = await harness.handler(buildPullOperation(projectId));

    expect(outcome).toEqual({ kind: 'failed', errorCode: PULL_FAILED_ERROR_CODE });
  });

  test('the decrypted token reaches the fetch call but never appears in any logged output', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedPendingPull(harness, projectId);
    harness.commandRunner.seedFetch(projectId, { remoteHead: REMOTE_HEAD });
    harness.commandRunner.seedMerge(projectId, { status: 'merged', headCommit: REMOTE_HEAD, changes: [] });

    await harness.handler(buildPullOperation(projectId));

    expect(harness.commandRunner.fetchCalls[0]?.input.token).toBe(TOKEN);
    for (const warning of harness.logger.warnings) {
      expect(warning.message).not.toContain(TOKEN);
      expect(JSON.stringify(warning.meta ?? {})).not.toContain(TOKEN);
    }
  });

  test('a merge whose changes do not reach the project is left running to be finished, never failed', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedPendingPull(harness, projectId);
    harness.commandRunner.seedFetch(projectId, { remoteHead: REMOTE_HEAD });
    harness.commandRunner.seedMerge(projectId, {
      status: 'merged',
      headCommit: REMOTE_HEAD,
      changes: [{ type: 'added', path: 'docs/new-page.adoc', content: Buffer.from('content'), mimeType: 'text/asciidoc' }],
    });
    harness.reconciler.failure = new GitCommandFailedError('the database is away');

    const outcome = await harness.handler(buildPullOperation(projectId));

    // Git has moved already: a failed operation could neither be undone nor finished.
    expect(outcome).toEqual({ kind: 'unfinished' });
    expect(harness.reconciler.calls).toHaveLength(1);
  });
  test('finishes what an earlier run left in git before anything else, and succeeds on it', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedPendingPull(harness, projectId);
    harness.commandRunner.seedInterrupted(projectId, {
      success: true,
      value: { status: 'finished', headCommit: 'b'.repeat(40), changes: [] },
    });

    const outcome = await harness.handler(buildPullOperation(projectId));

    expect(outcome).toEqual({ kind: 'succeeded' });
    expect(harness.commandRunner.finishInterruptedCalls).toHaveLength(1);
    expect(harness.commandRunner.fetchCalls).toHaveLength(0);
  });

  test('is claimed again, touching nothing, while what an earlier run left can not be finished', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedPendingPull(harness, projectId);
    harness.commandRunner.seedInterrupted(projectId, { success: false, error: new GitCommandFailedError('index.lock is held') });

    const outcome = await harness.handler(buildPullOperation(projectId));

    expect(outcome).toEqual({ kind: 'unfinished' });
    expect(harness.commandRunner.fetchCalls).toHaveLength(0);
  });
});
