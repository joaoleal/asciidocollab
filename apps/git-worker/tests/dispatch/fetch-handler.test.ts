import { randomUUID } from 'crypto';
import {
  AuthenticationFailedError,
  GitCommandFailedError,
  GitOperation,
  GitOperationId,
  GitProvider,
  GitRepository,
  GitRepositoryId,
  type GitSyncStatus,
  ProjectId,
  RemoteHostNotAllowedError,
  RepositoryUnreachableError,
  RepositoryWebhook,
  RepositoryWebhookId,
  UserId,
} from '@asciidocollab/domain';
import {
  createFetchHandler,
  FETCH_CREDENTIAL_NOT_FOUND_ERROR_CODE,
  FETCH_FAILED_ERROR_CODE,
  FETCH_REPOSITORY_NOT_FOUND_ERROR_CODE,
} from '../../src/dispatch/fetch-handler.js';
import { InMemoryGitRepositoryRepository } from '../helpers/in-memory-git-repository-repository.js';
import { InMemoryGitCommandRunner } from '../helpers/in-memory-git-command-runner.js';
import { FakePushCredentialSource } from '../helpers/fake-push-credential-source.js';
import { InMemoryRepositoryWebhookRepository } from '../helpers/in-memory-repository-webhook-repository.js';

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
class SpyLogger {
  readonly warnings: Array<{ message: string; meta?: Record<string, unknown> }> = [];

  warn(message: string, meta?: Record<string, unknown>): void {
    this.warnings.push({ message, meta });
  }
}

function buildHarness() {
  const gitRepositoryRepository = new InMemoryGitRepositoryRepository();
  const commandRunner = new InMemoryGitCommandRunner();
  const credentialSource = new FakePushCredentialSource();
  const logger = new SpyLogger();

  const handler = createFetchHandler({
    gitRepositoryRepository,
    commandRunner,
    credentialSource,
    logger,
  });

  return { handler, gitRepositoryRepository, commandRunner, credentialSource, logger };
}

/** Builds the `GitOperation` the run loop would have claimed for an enqueued background FETCH. */
function buildFetchOperation(projectId: ProjectId): GitOperation {
  return new GitOperation(GitOperationId.create(randomUUID()), projectId, 'FETCH', 'RUNNING', ACTOR_ID, null);
}

/** Seeds a connected `GitRepository` link and its decryptable stored credential (what CONNECT left behind). */
async function seedConnected(
  harness: ReturnType<typeof buildHarness>,
  projectId: ProjectId,
  syncStatus: GitSyncStatus = 'UP_TO_DATE',
  credential: SeededCredential = GITHUB_CREDENTIAL,
): Promise<void> {
  await harness.gitRepositoryRepository.save(
    new GitRepository(
      GitRepositoryId.create(randomUUID()),
      projectId,
      GitProvider.create(credential.provider),
      REMOTE_URL,
      projectId.value,
      CURRENT_BRANCH,
      syncStatus,
      'main',
      'previous-remote-head-commit-hash',
      null,
      new Date('2024-01-01T00:00:00.000Z'),
      ACTOR_ID,
    ),
  );
  harness.credentialSource.seed(projectId, TOKEN, credential.accountUsername);
}

describe('createFetchHandler', () => {
  test('a background fetch of Bitbucket Data Center presents the stored account username', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedConnected(harness, projectId, 'UP_TO_DATE', DATA_CENTER_CREDENTIAL);
    harness.commandRunner.seedFetch(projectId, { remoteHead: REMOTE_HEAD });
    harness.commandRunner.seedBehindAhead(projectId, { behind: 0, ahead: 0 });

    await harness.handler(buildFetchOperation(projectId));

    expect(harness.commandRunner.fetchIfPublishedCalls.map((call) => call.input.username)).toEqual(['jsmith']);
  });

  test('a successful refresh succeeds and advances the stored sync status', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedConnected(harness, projectId);
    harness.commandRunner.seedFetch(projectId, { remoteHead: REMOTE_HEAD });
    harness.commandRunner.seedBehindAhead(projectId, { behind: 2, ahead: 0 });

    const outcome = await harness.handler(buildFetchOperation(projectId));

    expect(outcome).toEqual({ kind: 'succeeded' });
    expect(harness.commandRunner.fetchIfPublishedCalls).toEqual([
      { projectId, input: { remoteUrl: REMOTE_URL, token: TOKEN, username: 'x-access-token', branch: CURRENT_BRANCH } },
    ]);
    const saved = await harness.gitRepositoryRepository.findByProjectId(projectId);
    expect(saved?.syncStatus).toBe('BEHIND');
    expect(saved?.lastKnownRemoteHead).toBe(REMOTE_HEAD);
  });

  test('a current branch the remote has never had succeeds as AHEAD instead of failing the refresh', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedConnected(harness, projectId);
    harness.commandRunner.seedUnpublishedBranch(projectId);
    harness.commandRunner.seedBehindAhead(projectId, { behind: 0, ahead: 3, published: false });

    const outcome = await harness.handler(buildFetchOperation(projectId));

    expect(outcome).toEqual({ kind: 'succeeded' });
    // The strict fetch a pull relies on (which fails for such a branch) is never used here.
    expect(harness.commandRunner.fetchCalls).toHaveLength(0);
    const saved = await harness.gitRepositoryRepository.findByProjectId(projectId);
    expect(saved?.syncStatus).toBe('AHEAD');
    expect(saved?.lastKnownRemoteHead).toBeNull();
  });

  test('missing GitRepository row fails without throwing, and never attempts a fetch', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());

    const outcome = await harness.handler(buildFetchOperation(projectId));

    expect(outcome).toEqual({ kind: 'failed', errorCode: FETCH_REPOSITORY_NOT_FOUND_ERROR_CODE });
    expect(harness.commandRunner.fetchIfPublishedCalls).toHaveLength(0);
  });

  test('missing stored credential fails without throwing, and never attempts a fetch', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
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
    // No credentialSource.seed call.

    const outcome = await harness.handler(buildFetchOperation(projectId));

    expect(outcome).toEqual({ kind: 'failed', errorCode: FETCH_CREDENTIAL_NOT_FOUND_ERROR_CODE });
    expect(harness.commandRunner.fetchIfPublishedCalls).toHaveLength(0);
  });

  test('a remote host the egress policy refuses fails with its own code, not "unreachable"', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedConnected(harness, projectId);
    harness.commandRunner.seedFetchFailure(projectId, new RemoteHostNotAllowedError());

    const outcome = await harness.handler(buildFetchOperation(projectId));

    expect(outcome).toEqual({ kind: 'failed', errorCode: 'remote_host_not_allowed' });
  });

  test('an unreachable remote fails the fetch with the mapped safe code', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedConnected(harness, projectId);
    harness.commandRunner.seedFetchFailure(projectId, new RepositoryUnreachableError());

    const outcome = await harness.handler(buildFetchOperation(projectId));

    expect(outcome).toEqual({ kind: 'failed', errorCode: 'repository_unreachable' });
  });

  test('a rejected credential fails the fetch with the mapped safe code', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedConnected(harness, projectId);
    harness.commandRunner.seedFetchFailure(projectId, new AuthenticationFailedError());

    const outcome = await harness.handler(buildFetchOperation(projectId));

    expect(outcome).toEqual({ kind: 'failed', errorCode: 'authentication_failed' });
  });

  test('a rejected credential marks the repository NEEDS_REAUTH so the sweep skips it until it is rotated', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedConnected(harness, projectId);
    harness.commandRunner.seedFetchFailure(projectId, new AuthenticationFailedError());

    const outcome = await harness.handler(buildFetchOperation(projectId));

    expect(outcome).toEqual({ kind: 'failed', errorCode: 'authentication_failed' });
    const saved = await harness.gitRepositoryRepository.findByProjectId(projectId);
    expect(saved?.syncStatus).toBe('NEEDS_REAUTH');
  });

  test('a non-auth failure leaves the stored sync status untouched', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedConnected(harness, projectId);
    harness.commandRunner.seedFetchFailure(projectId, new RepositoryUnreachableError());

    const outcome = await harness.handler(buildFetchOperation(projectId));

    expect(outcome).toEqual({ kind: 'failed', errorCode: 'repository_unreachable' });
    const saved = await harness.gitRepositoryRepository.findByProjectId(projectId);
    expect(saved?.syncStatus).toBe('UP_TO_DATE');
  });

  test('an auth failure never overrides a CONFLICTED repository — the conflict outranks a re-auth prompt', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedConnected(harness, projectId, 'CONFLICTED');
    harness.commandRunner.seedFetchFailure(projectId, new AuthenticationFailedError());

    const outcome = await harness.handler(buildFetchOperation(projectId));

    expect(outcome).toEqual({ kind: 'failed', errorCode: 'authentication_failed' });
    const saved = await harness.gitRepositoryRepository.findByProjectId(projectId);
    expect(saved?.syncStatus).toBe('CONFLICTED');
  });

  test('a rejected credential while the repository row is deleted mid-fetch does not throw and never recreates the row', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedConnected(harness, projectId);
    harness.commandRunner.seedFetchFailure(projectId, new AuthenticationFailedError());
    // Simulates the row being disconnected/deleted during the multi-second `fetch` call: by the
    // time the handler's post-failure write runs, there is no row left to mark. It must not throw
    // and — being a conditional `updateMany`-style write, never an upsert — must not recreate one.
    const originalFetch = harness.commandRunner.fetchIfPublished.bind(harness.commandRunner);
    jest.spyOn(harness.commandRunner, 'fetchIfPublished').mockImplementationOnce(async (id, input) => {
      const stored = await harness.gitRepositoryRepository.findByProjectId(id);
      await harness.gitRepositoryRepository.delete(stored!.id);
      return originalFetch(id, input);
    });

    const outcome = await harness.handler(buildFetchOperation(projectId));

    expect(outcome).toEqual({ kind: 'failed', errorCode: 'authentication_failed' });
    const saved = await harness.gitRepositoryRepository.findByProjectId(projectId);
    expect(saved).toBeNull();
  });

  test('a generic fetch failure falls back to the stable failure code', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedConnected(harness, projectId);
    harness.commandRunner.seedFetchFailure(projectId, new GitCommandFailedError('fetch failed'));

    const outcome = await harness.handler(buildFetchOperation(projectId));

    expect(outcome).toEqual({ kind: 'failed', errorCode: FETCH_FAILED_ERROR_CODE });
  });

  test('the decrypted token reaches the fetch call but never appears in any logged output', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedConnected(harness, projectId);
    harness.commandRunner.seedFetch(projectId, { remoteHead: REMOTE_HEAD });
    harness.commandRunner.seedBehindAhead(projectId, { behind: 0, ahead: 0 });

    await harness.handler(buildFetchOperation(projectId));

    expect(harness.commandRunner.fetchIfPublishedCalls[0]?.input.token).toBe(TOKEN);
    for (const warning of harness.logger.warnings) {
      expect(warning.message).not.toContain(TOKEN);
      expect(JSON.stringify(warning.meta ?? {})).not.toContain(TOKEN);
    }
  });
});

describe('a remote change no webhook delivery announced', () => {
  const previousFetchAt = new Date('2026-12-01T10:00:00.000Z');
  const fetchedAt = new Date('2026-12-01T10:30:00.000Z');
  const previousHead = 'previous-remote-head-commit-hash';

  async function scenario(options: { remoteHead: string; delivery: Date | null; active?: boolean; lastSyncAt?: Date | null }) {
    const projectId = ProjectId.create(randomUUID());
    const repositoryId = GitRepositoryId.create(randomUUID());
    const gitRepositoryRepository = new InMemoryGitRepositoryRepository();
    await gitRepositoryRepository.save(
      new GitRepository(
        repositoryId,
        projectId,
        GitProvider.create('github'),
        REMOTE_URL,
        projectId.value,
        CURRENT_BRANCH,
        'UP_TO_DATE',
        'main',
        previousHead,
        options.lastSyncAt === undefined ? previousFetchAt : options.lastSyncAt,
        new Date('2024-01-01T00:00:00.000Z'),
        ACTOR_ID,
      ),
    );
    const commandRunner = new InMemoryGitCommandRunner();
    commandRunner.seedFetch(projectId, { remoteHead: options.remoteHead });
    commandRunner.seedBehindAhead(projectId, { behind: 1, ahead: 0 });
    const credentialSource = new FakePushCredentialSource();
    credentialSource.seed(projectId, TOKEN);
    const webhooks = new InMemoryRepositoryWebhookRepository();
    const pending = RepositoryWebhook.pending(RepositoryWebhookId.create(randomUUID()), projectId, repositoryId, GitProvider.create('github'));
    let webhook = options.active === false ? pending : pending.activated('7', new Date('2026-11-01T00:00:00.000Z'));
    if (options.delivery !== null) webhook = webhook.withDelivery(options.delivery, true);
    await webhooks.save(webhook);
    const handler = createFetchHandler({
      gitRepositoryRepository,
      commandRunner,
      credentialSource,
      webhookRepository: webhooks,
      now: () => fetchedAt,
    });

    const outcome = await handler(buildFetchOperation(projectId));
    return { outcome, stored: await webhooks.findByProjectId(projectId) };
  }

  test('is recorded when the head moved and no delivery arrived since the previous fetch', async () => {
    const { outcome, stored } = await scenario({ remoteHead: REMOTE_HEAD, delivery: new Date('2026-12-01T09:00:00.000Z') });
    expect(outcome).toEqual({ kind: 'succeeded' });
    expect(stored?.missedDeliveryAt).toEqual(fetchedAt);
  });

  test('is recorded for a webhook that never delivered at all', async () => {
    const { stored } = await scenario({ remoteHead: REMOTE_HEAD, delivery: null });
    expect(stored?.missedDeliveryAt).toEqual(fetchedAt);
  });

  test('is not recorded when a delivery announced the change', async () => {
    const { stored } = await scenario({ remoteHead: REMOTE_HEAD, delivery: new Date('2026-12-01T10:20:00.000Z') });
    expect(stored?.missedDeliveryAt).toBeNull();
  });

  test('is not recorded when the head did not move', async () => {
    const { stored } = await scenario({ remoteHead: previousHead, delivery: null });
    expect(stored?.missedDeliveryAt).toBeNull();
  });

  test('is not recorded for a webhook that is not registered', async () => {
    const { stored } = await scenario({ remoteHead: REMOTE_HEAD, delivery: null, active: false });
    expect(stored?.missedDeliveryAt).toBeNull();
  });

  test('is not recorded on the first fetch, which has nothing to compare with', async () => {
    const { stored } = await scenario({ remoteHead: REMOTE_HEAD, delivery: null, lastSyncAt: null });
    expect(stored?.missedDeliveryAt).toBeNull();
  });
});
