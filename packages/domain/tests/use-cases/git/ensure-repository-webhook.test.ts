import { EnsureRepositoryWebhookUseCase } from '../../../src/use-cases/git/ensure-repository-webhook';
import { RepositoryWebhook } from '../../../src/entities/repository-webhook';
import { GitRepository } from '../../../src/entities/git-repository';
import { RepositoryWebhookId } from '../../../src/value-objects/ids/repository-webhook-id';
import { GitRepositoryId } from '../../../src/value-objects/ids/git-repository-id';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { GitProvider } from '../../../src/value-objects/project/git-provider';
import type {
  RepositoryWebhookRegistrar,
  WebhookProviderCredential,
  WebhookRegistrationOutcome,
  WebhookRegistrationRequest,
} from '../../../src/ports/git/repository-webhook-registrar';
import { InMemoryRepositoryWebhookRepository } from '../../ports/git/in-memory-repository-webhook-repository';

const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440000');
const REPOSITORY_ID = GitRepositoryId.create('550e8400-e29b-41d4-a716-446655440099');
const WEBHOOK_ID = RepositoryWebhookId.create('550e8400-e29b-41d4-a716-446655440010');
const REMOTE_URL = 'https://github.com/o/r.git';
const NOW = new Date('2026-12-01T10:00:00Z');
const RETRY_MS = 3_600_000;
const CREDENTIAL: WebhookProviderCredential = { token: 'ghp_token', accountUsername: null };
const REPOSITORY = new GitRepository(REPOSITORY_ID, PROJECT_ID, GitProvider.create('github'), REMOTE_URL, 'ref');

/** A registrar fake that records every request and answers with a scripted outcome. */
class RecordingRegistrar implements RepositoryWebhookRegistrar {
  readonly requests: WebhookRegistrationRequest[] = [];
  secretStoredBeforeCall: string | null = null;
  constructor(
    private readonly outcome: WebhookRegistrationOutcome | Error,
    private readonly onRegister?: () => Promise<void>,
  ) {}
  async register(request: WebhookRegistrationRequest): Promise<WebhookRegistrationOutcome> {
    this.requests.push(request);
    await this.onRegister?.();
    if (this.outcome instanceof Error) throw this.outcome;
    return this.outcome;
  }
  async deregister(): Promise<{ ok: true }> {
    return { ok: true };
  }
}

function build(options: {
  registrar?: RepositoryWebhookRegistrar;
  enabled?: boolean;
  webhooks?: InMemoryRepositoryWebhookRepository;
}) {
  const webhooks = options.webhooks ?? new InMemoryRepositoryWebhookRepository();
  const useCase = new EnsureRepositoryWebhookUseCase(
    webhooks,
    { forProvider: (provider) => (provider.value === 'github' ? options.registrar : undefined) },
    {
      callbackUrlFor:
        options.enabled === false
          ? null
          : (provider, id) => `https://collab.example.com/api/git/webhooks/${provider.value}/${id.value}`,
      retryIntervalMs: RETRY_MS,
    },
    () => 'generated-secret',
    () => WEBHOOK_ID,
  );
  return { useCase, webhooks };
}

const loadCredential = async () => CREDENTIAL;

describe('EnsureRepositoryWebhookUseCase', () => {
  it('registers a webhook for a repository that has none and records it active', async () => {
    const registrar = new RecordingRegistrar({ ok: true, providerHookId: '123' });
    const { useCase, webhooks } = build({ registrar });

    const result = await useCase.execute({ repository: REPOSITORY, loadCredential, now: NOW });

    expect(registrar.requests).toEqual([
      {
        remoteUrl: REMOTE_URL,
        callbackUrl: `https://collab.example.com/api/git/webhooks/github/${WEBHOOK_ID.value}`,
        secret: 'generated-secret',
        credential: CREDENTIAL,
      },
    ]);
    expect(result.success && result.value.status).toBe('ACTIVE');
    const stored = await webhooks.findByProjectId(PROJECT_ID);
    expect(stored?.providerHookId).toBe('123');
    const recorded1 = await webhooks.loadSecret(WEBHOOK_ID);
    expect(recorded1).toBe('generated-secret');
  });

  it('stores the id and secret before calling the provider, so its immediate test delivery verifies', async () => {
    const webhooks = new InMemoryRepositoryWebhookRepository();
    let secretDuringCall: string | null = null;
    const registrar = new RecordingRegistrar({ ok: true, providerHookId: '1' }, async () => {
      secretDuringCall = await webhooks.loadSecret(WEBHOOK_ID);
    });
    const { useCase } = build({ registrar, webhooks });

    await useCase.execute({ repository: REPOSITORY, loadCredential, now: NOW });

    expect(secretDuringCall).toBe('generated-secret');
  });

  it('records why the provider refused, so the repository stays on polling', async () => {
    const { useCase, webhooks } = build({ registrar: new RecordingRegistrar({ ok: false, reason: 'insufficient_permission' }) });

    await useCase.execute({ repository: REPOSITORY, loadCredential, now: NOW });

    const stored = await webhooks.findByProjectId(PROJECT_ID);
    expect(stored?.status).toBe('FAILED');
    expect(stored?.failureReason).toBe('insufficient_permission');
    expect(stored?.lastAttemptAt).toEqual(NOW);
  });

  it('treats a registrar that throws as an unreachable provider', async () => {
    const { useCase, webhooks } = build({ registrar: new RecordingRegistrar(new Error('socket hang up')) });
    const result = await useCase.execute({ repository: REPOSITORY, loadCredential, now: NOW });
    expect(result.success).toBe(true);
    const recorded2 = await webhooks.findByProjectId(PROJECT_ID);
    expect(recorded2?.failureReason).toBe('provider_unreachable');
  });

  it('marks webhooks disabled without contacting the provider when the server has no public URL', async () => {
    const registrar = new RecordingRegistrar({ ok: true, providerHookId: '1' });
    const { useCase, webhooks } = build({ registrar, enabled: false });

    await useCase.execute({ repository: REPOSITORY, loadCredential, now: NOW });

    expect(registrar.requests).toHaveLength(0);
    const recorded3 = await webhooks.findByProjectId(PROJECT_ID);
    expect(recorded3?.failureReason).toBe('webhooks_disabled');
  });

  it('leaves an already-disabled or active webhook untouched while the server has no public URL', async () => {
    for (const existing of [
      RepositoryWebhook.pending(WEBHOOK_ID, PROJECT_ID, REPOSITORY_ID, GitProvider.create('github')).failed('webhooks_disabled', NOW),
      RepositoryWebhook.pending(WEBHOOK_ID, PROJECT_ID, REPOSITORY_ID, GitProvider.create('github')).activated('5', NOW),
    ]) {
      const webhooks = new InMemoryRepositoryWebhookRepository();
      await webhooks.save(existing);
      const { useCase } = build({ enabled: false, webhooks });
      const later = new Date(NOW.getTime() + 10 * RETRY_MS);
      await useCase.execute({ repository: REPOSITORY, loadCredential, now: later });
      const recorded4 = await webhooks.findByProjectId(PROJECT_ID);
      expect(recorded4).toBe(existing);
    }
  });

  it('registers at once when webhooks become enabled after being disabled', async () => {
    const webhooks = new InMemoryRepositoryWebhookRepository();
    await webhooks.save(
      RepositoryWebhook.pending(WEBHOOK_ID, PROJECT_ID, REPOSITORY_ID, GitProvider.create('github')).failed('webhooks_disabled', NOW),
    );
    const registrar = new RecordingRegistrar({ ok: true, providerHookId: '8' });
    const { useCase } = build({ registrar, webhooks });

    await useCase.execute({ repository: REPOSITORY, loadCredential, now: new Date(NOW.getTime() + 1) });

    expect(registrar.requests).toHaveLength(1);
  });

  it('does not retry a failed registration before the retry interval, then retries with the same id and secret', async () => {
    const webhooks = new InMemoryRepositoryWebhookRepository();
    await webhooks.save(
      RepositoryWebhook.pending(WEBHOOK_ID, PROJECT_ID, REPOSITORY_ID, GitProvider.create('github')).failed('provider_unreachable', NOW),
      'kept-secret',
    );
    const registrar = new RecordingRegistrar({ ok: true, providerHookId: '9' });
    const { useCase } = build({ registrar, webhooks });

    await useCase.execute({ repository: REPOSITORY, loadCredential, now: new Date(NOW.getTime() + RETRY_MS - 1) });
    expect(registrar.requests).toHaveLength(0);

    await useCase.execute({ repository: REPOSITORY, loadCredential, now: new Date(NOW.getTime() + RETRY_MS) });
    expect(registrar.requests.map((request) => request.secret)).toEqual(['kept-secret']);
    expect(registrar.requests[0].callbackUrl).toContain(WEBHOOK_ID.value);
  });

  it('never contacts the provider again for an active webhook', async () => {
    const webhooks = new InMemoryRepositoryWebhookRepository();
    await webhooks.save(
      RepositoryWebhook.pending(WEBHOOK_ID, PROJECT_ID, REPOSITORY_ID, GitProvider.create('github')).activated('5', NOW),
    );
    const registrar = new RecordingRegistrar({ ok: true, providerHookId: '6' });
    const { useCase } = build({ registrar, webhooks });
    await useCase.execute({ repository: REPOSITORY, loadCredential, now: new Date(NOW.getTime() + 10 * RETRY_MS) });
    expect(registrar.requests).toHaveLength(0);
  });

  it('records an unsupported remote when no registrar serves the provider', async () => {
    const { useCase, webhooks } = build({});
    await useCase.execute({ repository: REPOSITORY, loadCredential, now: NOW });
    const recorded5 = await webhooks.findByProjectId(PROJECT_ID);
    expect(recorded5?.failureReason).toBe('unsupported_remote');
  });

  it('records a missing credential without contacting the provider', async () => {
    const registrar = new RecordingRegistrar({ ok: true, providerHookId: '1' });
    const { useCase, webhooks } = build({ registrar });
    await useCase.execute({ repository: REPOSITORY, loadCredential: async () => null, now: NOW });
    expect(registrar.requests).toHaveLength(0);
    const recorded6 = await webhooks.findByProjectId(PROJECT_ID);
    expect(recorded6?.failureReason).toBe('credential_missing');
  });
});
