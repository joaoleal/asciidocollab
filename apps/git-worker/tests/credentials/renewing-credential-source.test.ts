import { randomUUID } from 'node:crypto';
import {
  GitOperation,
  GitOperationId,
  GitProvider,
  GitRepository,
  GitRepositoryId,
  ProjectId,
  UserId,
} from '@asciidocollab/domain';
import type { GitTokenLifetime } from '@asciidocollab/infrastructure';
import type { GitCredentialRenewalOutcome } from '@asciidocollab/shared';
import {
  createRenewingCredentialSource,
  orNoCredential,
  withCredentialRefusalAsResult,
  type CredentialSource,
} from '../../src/credentials/renewing-credential-source.js';
import { createFetchHandler } from '../../src/dispatch/fetch-handler.js';
import { dispatchGitOperation } from '../../src/dispatch/git-operation-dispatcher.js';
import { FakePushCredentialSource } from '../helpers/fake-push-credential-source.js';
import { InMemoryGitCommandRunner } from '../helpers/in-memory-git-command-runner.js';
import { InMemoryGitRepositoryRepository } from '../helpers/in-memory-git-repository-repository.js';

const MINUTE_MS = 60_000;
const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440002');
const ACTOR_ID = UserId.create('550e8400-e29b-41d4-a716-446655440001');

/** A project connected by the guided flow, whose token the API renews (or not) as `outcome` says. */
async function connectedProject(expiresInMs: number | null, outcome: GitCredentialRenewalOutcome | Error = 'usable') {
  const lifetime: GitTokenLifetime = {
    expiresAt: expiresInMs === null ? null : new Date(Date.now() + expiresInMs),
    renewable: expiresInMs !== null,
  };
  const store = new FakePushCredentialSource();
  store.seed(PROJECT_ID, 'old-token');
  const gitRepositoryRepository = new InMemoryGitRepositoryRepository();
  await gitRepositoryRepository.save(
    new GitRepository(
      GitRepositoryId.create(randomUUID()),
      PROJECT_ID,
      GitProvider.create('gitlab'),
      'https://gitlab.com/acme/handbook.git',
      PROJECT_ID.value,
      'main',
      'UP_TO_DATE',
    ),
  );
  const renewed: string[] = [];
  const errors: string[] = [];
  const source = createRenewingCredentialSource({
    store,
    renewals: { lifetimeOf: async () => lifetime },
    renewer: {
      renew: async (projectId) => {
        renewed.push(projectId.value);
        if (outcome instanceof Error) throw outcome;
        if (outcome === 'usable') store.seed(PROJECT_ID, 'new-token');
        return outcome;
      },
    },
    gitRepositoryRepository,
    logger: { error: (_fields, message) => errors.push(message) },
  });
  const commandRunner = new InMemoryGitCommandRunner();
  commandRunner.seedFetch(PROJECT_ID, { remoteHead: 'b'.repeat(40) });
  commandRunner.seedBehindAhead(PROJECT_ID, { behind: 0, ahead: 0 });
  const syncStatus = async () => {
    const gitRepository = await gitRepositoryRepository.findByProjectId(PROJECT_ID);
    return gitRepository?.syncStatus;
  };
  const fetchRemote = () =>
    dispatchGitOperation(
      new GitOperation(GitOperationId.create(randomUUID()), PROJECT_ID, 'FETCH', 'RUNNING', ACTOR_ID, null),
      { FETCH: createFetchHandler({ gitRepositoryRepository, commandRunner, credentialSource: source }) },
    );
  return { source, renewed, errors, commandRunner, syncStatus, fetchRemote };
}

async function tokenFrom(source: CredentialSource): Promise<string | undefined> {
  const credential = await source.loadDecrypted(PROJECT_ID);
  return credential?.token;
}

describe('the credential git commands are run with', () => {
  it.each([
    ['has run out', -MINUTE_MS],
    ['is about to run out', 2 * MINUTE_MS],
  ])('is renewed first when it %s', async (_name, expiresInMs) => {
    const { source, renewed } = await connectedProject(expiresInMs);

    expect(await tokenFrom(source)).toBe('new-token');
    expect(renewed).toEqual([PROJECT_ID.value]);
  });

  it.each([
    ['works for a while', 60 * MINUTE_MS],
    ['does not run out, as one a user typed in', null],
  ])('is used as it is when it %s', async (_name, expiresInMs) => {
    const { source, renewed } = await connectedProject(expiresInMs);

    expect(await tokenFrom(source)).toBe('old-token');
    expect(renewed).toEqual([]);
  });

  it.each([['unavailable'], [new Error('connect ECONNREFUSED')]] satisfies [GitCredentialRenewalOutcome | Error][])(
    'is used for its last minutes when no new one can be had (%s)',
    async (outcome) => {
      const { source } = await connectedProject(2 * MINUTE_MS, outcome);

      expect(await tokenFrom(source)).toBe('old-token');
    },
  );
});

describe('an operation whose credential has run out', () => {
  it('runs with the renewed token', async () => {
    const { fetchRemote, commandRunner } = await connectedProject(-MINUTE_MS);

    expect(await fetchRemote()).toEqual({ kind: 'succeeded' });
    expect(JSON.stringify(commandRunner.fetchIfPublishedCalls)).toContain('new-token');
  });

  it('tells the user to connect again when the provider refuses, without trying git', async () => {
    const { fetchRemote, commandRunner, syncStatus } = await connectedProject(-MINUTE_MS, 'refused');

    expect(await fetchRemote()).toEqual({ kind: 'failed', errorCode: 'connection_expired' });
    expect(commandRunner.fetchIfPublishedCalls).toEqual([]);
    expect(await syncStatus()).toBe('NEEDS_REAUTH');
  });

  it('can be tried again later when nothing could be found out', async () => {
    const { fetchRemote, syncStatus, errors } = await connectedProject(-MINUTE_MS, new Error('connect ECONNREFUSED'));

    expect(await fetchRemote()).toEqual({ kind: 'failed', errorCode: 'repository_unreachable' });
    expect(await syncStatus()).toBe('UP_TO_DATE');
    expect(errors).toHaveLength(1);
  });
});

async function refusalOf(outcome: GitCredentialRenewalOutcome): Promise<string> {
  const { source } = await connectedProject(-MINUTE_MS, outcome);
  const preview = withCredentialRefusalAsResult(async () => ({ success: true, value: await tokenFrom(source) }));
  const result = await preview({});
  return result.success ? 'none' : result.error.name;
}

describe('a call from the API whose credential has run out', () => {
  it('is refused like any other', async () => {
    expect(await refusalOf('refused')).toBe('RepositoryConnectionExpiredError');
    expect(await refusalOf('unavailable')).toBe('RepositoryUnreachableError');
    expect(await refusalOf('usable')).toBe('none');
  });

  it('still fails on anything else', async () => {
    const broken = withCredentialRefusalAsResult(() => Promise.reject(new Error('database gone')));

    await expect(broken({})).rejects.toThrow('database gone');
  });
});

describe('work on webhooks', () => {
  it('goes without a credential that cannot be used', async () => {
    const { source } = await connectedProject(-MINUTE_MS, 'refused');

    expect(await orNoCredential(source).loadDecrypted(PROJECT_ID)).toBeNull();
  });

  it('gets a renewed one when there is one, and does not hide other failures', async () => {
    const { source } = await connectedProject(-MINUTE_MS);
    const broken = orNoCredential({ loadDecrypted: () => Promise.reject(new Error('database gone')) });

    expect(await tokenFrom(orNoCredential(source))).toBe('new-token');
    await expect(broken.loadDecrypted(PROJECT_ID)).rejects.toThrow('database gone');
  });
});
