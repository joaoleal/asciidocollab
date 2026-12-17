import { SweepPendingWebhookDeregistrationsUseCase } from '../../../src/use-cases/git/sweep-pending-webhook-deregistrations';
import { RepositoryWebhookId } from '../../../src/value-objects/ids/repository-webhook-id';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { GitProvider } from '../../../src/value-objects/project/git-provider';
import { Project } from '../../../src/entities/project';
import { ProjectName } from '../../../src/value-objects/project/project-name';
import type { PendingWebhookDeregistration } from '../../../src/ports/git/pending-webhook-deregistration-repository';
import type {
  RepositoryWebhookRegistrar,
  WebhookDeregistrationOutcome,
  WebhookDeregistrationRequest,
  WebhookLookupOutcome,
  WebhookLookupRequest,
} from '../../../src/ports/git/repository-webhook-registrar';
import { InMemoryPendingWebhookDeregistrationRepository } from '../../ports/git/in-memory-pending-webhook-deregistration-repository';
import { InMemoryProjectRepository } from '../../ports/project/in-memory-project.repository';

const NOW = new Date('2026-12-01T10:00:00Z');
const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440000');
const WEBHOOK_ID = RepositoryWebhookId.create('550e8400-e29b-41d4-a716-446655440010');
const REMOTE_URL = 'https://github.com/o/r.git';
const CREDENTIAL = { token: 'ghp_token', accountUsername: null };
const CALLBACK = `https://collab.example.com/api/git/webhooks/github/${WEBHOOK_ID.value}`;
const RETRY_MS = 60_000;

const RECORD: PendingWebhookDeregistration = {
  id: 'pending-1',
  projectId: PROJECT_ID,
  webhookId: WEBHOOK_ID,
  provider: GitProvider.create('github'),
  remoteUrl: REMOTE_URL,
  providerHookId: '5',
  attempts: 0,
};

class RecordingRegistrar implements RepositoryWebhookRegistrar {
  readonly lookups: WebhookLookupRequest[] = [];
  readonly deletions: WebhookDeregistrationRequest[] = [];
  lookupOutcome: WebhookLookupOutcome = { ok: true, providerHookIds: [] };
  deletionOutcome: WebhookDeregistrationOutcome = { ok: true };
  async register(): Promise<never> {
    throw new Error('not expected');
  }
  async deregister(request: WebhookDeregistrationRequest): Promise<WebhookDeregistrationOutcome> {
    this.deletions.push(request);
    return this.deletionOutcome;
  }
  async findHooks(request: WebhookLookupRequest): Promise<WebhookLookupOutcome> {
    this.lookups.push(request);
    return this.lookupOutcome;
  }
  async verify(): Promise<never> {
    throw new Error('not expected');
  }
}

function build(options: { record?: PendingWebhookDeregistration; projectExists?: boolean; enabled?: boolean } = {}) {
  const pending = new InMemoryPendingWebhookDeregistrationRepository();
  pending.seed(options.record ?? RECORD, CREDENTIAL, NOW);
  const projects = new InMemoryProjectRepository();
  const registrar = new RecordingRegistrar();
  const useCase = new SweepPendingWebhookDeregistrationsUseCase(
    pending,
    projects,
    { forProvider: () => registrar },
    {
      callbackUrlFor: options.enabled === false ? null : (provider, id) => `https://collab.example.com/api/git/webhooks/${provider.value}/${id.value}`,
      retryIntervalMs: RETRY_MS,
      maxRetryIntervalMs: 4 * RETRY_MS,
      maxAttempts: 3,
      batchSize: 10,
    },
  );
  return { useCase, pending, projects, registrar };
}

describe('SweepPendingWebhookDeregistrationsUseCase', () => {
  it('deletes the recorded hook and every hook delivering to the webhook URL, then forgets the record', async () => {
    const { useCase, pending, registrar } = build();
    registrar.lookupOutcome = { ok: true, providerHookIds: ['5', '9'] };

    const result = await useCase.execute(NOW);

    expect(result).toEqual({ success: true, value: { deleted: 1, postponed: 0, dropped: 0 } });
    expect(registrar.lookups).toEqual([{ remoteUrl: REMOTE_URL, callbackUrl: CALLBACK, credential: CREDENTIAL }]);
    expect(registrar.deletions.map((request) => request.providerHookId)).toEqual(['5', '9']);
    expect(registrar.deletions[0]).toEqual({ remoteUrl: REMOTE_URL, providerHookId: '5', credential: CREDENTIAL });
    expect(pending.held()).toEqual([]);
  });

  it('finds a hook whose id was never recorded through its delivery URL', async () => {
    const { useCase, registrar } = build({ record: { ...RECORD, providerHookId: null } });
    registrar.lookupOutcome = { ok: true, providerHookIds: ['12'] };

    await useCase.execute(NOW);

    expect(registrar.deletions.map((request) => request.providerHookId)).toEqual(['12']);
  });

  it('deletes only the recorded hook when the server no longer has a public URL to match on', async () => {
    const { useCase, registrar } = build({ enabled: false });

    await useCase.execute(NOW);

    expect(registrar.lookups).toHaveLength(0);
    expect(registrar.deletions.map((request) => request.providerHookId)).toEqual(['5']);
  });

  it('drops the record without touching the provider when the project still exists', async () => {
    const { useCase, pending, projects, registrar } = build();
    await projects.save(new Project(PROJECT_ID, ProjectName.create('Still here'), null, [], null));

    const result = await useCase.execute(NOW);

    expect(result.success && result.value.dropped).toBe(1);
    expect(registrar.lookups).toHaveLength(0);
    expect(registrar.deletions).toHaveLength(0);
    expect(pending.held()).toEqual([]);
  });

  it('retries a failed deletion with a doubling back-off, then gives up after the last attempt', async () => {
    const { useCase, pending, registrar } = build();
    registrar.deletionOutcome = { ok: false, reason: 'provider_unreachable' };

    const first = await useCase.execute(NOW);
    expect(first.success).toBe(true);
    expect(pending.held().map(({ dueAt }) => dueAt)).toEqual([new Date(NOW.getTime() + RETRY_MS)]);

    const second = new Date(NOW.getTime() + RETRY_MS);
    await useCase.execute(second);
    expect(pending.held().map(({ dueAt }) => dueAt)).toEqual([new Date(second.getTime() + 2 * RETRY_MS)]);

    const result = await useCase.execute(new Date(second.getTime() + 2 * RETRY_MS));
    expect(result.success && result.value.dropped).toBe(1);
    expect(pending.held()).toEqual([]);
  });

  it('retries when the hooks cannot be listed, deleting nothing', async () => {
    const { useCase, pending, registrar } = build();
    registrar.lookupOutcome = { ok: false, reason: 'provider_unreachable' };

    const result = await useCase.execute(NOW);

    expect(result.success && result.value.postponed).toBe(1);
    expect(registrar.deletions).toHaveLength(0);
    expect(pending.held()).toHaveLength(1);
  });

  it('leaves a record that is not yet due alone', async () => {
    const { useCase, registrar } = build();

    await useCase.execute(new Date(NOW.getTime() - 1));

    expect(registrar.lookups).toHaveLength(0);
  });
});
