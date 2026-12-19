import { EnsureRepositoryWebhookUseCase } from '../../../src/use-cases/git/ensure-repository-webhook';
import { RepositoryWebhook } from '../../../src/entities/repository-webhook';
import { GitRepository } from '../../../src/entities/git-repository';
import { RepositoryWebhookId } from '../../../src/value-objects/ids/repository-webhook-id';
import { GitRepositoryId } from '../../../src/value-objects/ids/git-repository-id';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { GitProvider } from '../../../src/value-objects/project/git-provider';
import type {
  RepositoryWebhookRegistrar,
  WebhookDeregistrationRequest,
  WebhookLookupOutcome,
  WebhookLookupRequest,
  WebhookProviderCredential,
  WebhookRegistrationOutcome,
  WebhookRegistrationRequest,
  WebhookVerificationOutcome,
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
  readonly lookups: WebhookLookupRequest[] = [];
  readonly verifications: WebhookDeregistrationRequest[] = [];
  readonly deletions: WebhookDeregistrationRequest[] = [];
  secretStoredBeforeCall: string | null = null;
  lookupOutcome: WebhookLookupOutcome = { ok: true, providerHookIds: [] };
  verificationOutcome: WebhookVerificationOutcome = { ok: true, exists: true };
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
  async deregister(request: WebhookDeregistrationRequest): Promise<{ ok: true }> {
    this.deletions.push(request);
    return { ok: true };
  }
  async findHooks(request: WebhookLookupRequest): Promise<WebhookLookupOutcome> {
    this.lookups.push(request);
    return this.lookupOutcome;
  }
  async verify(request: WebhookDeregistrationRequest): Promise<WebhookVerificationOutcome> {
    this.verifications.push(request);
    return this.verificationOutcome;
  }
}

function build(options: {
  registrar?: RepositoryWebhookRegistrar;
  enabled?: boolean;
  webhooks?: InMemoryRepositoryWebhookRepository;
  verifyIntervalMs?: number;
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
      ...(options.verifyIntervalMs === undefined ? {} : { verifyIntervalMs: options.verifyIntervalMs }),
    },
    () => 'generated-secret',
    () => WEBHOOK_ID,
  );
  return { useCase, webhooks };
}

const loadCredential = async () => CREDENTIAL;

/** A provider call held open until the test answers it. */
function heldOpen(): { answered: Promise<void>; answer: () => void } {
  const resolvers: (() => void)[] = [];
  const answered = new Promise<void>((resolve) => {
    resolvers.push(resolve);
  });
  return {
    answered,
    answer: () => {
      for (const resolve of resolvers) resolve();
    },
  };
}

/** A webhook store holding one active webhook (provider hook `5`, registered at {@link NOW}). */
async function activeWebhooks(): Promise<InMemoryRepositoryWebhookRepository> {
  const webhooks = new InMemoryRepositoryWebhookRepository();
  await webhooks.save(
    RepositoryWebhook.pending(WEBHOOK_ID, PROJECT_ID, REPOSITORY_ID, GitProvider.create('github')).activated('5', NOW),
    'kept-secret',
  );
  return webhooks;
}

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

  it("keeps the provider's explanation of a refused registration", async () => {
    const refusal = { ok: false as const, reason: 'provider_rejected' as const, detail: 'Not an allowed webhook destination: URL resolution failed' };
    const { useCase, webhooks } = build({ registrar: new RecordingRegistrar(refusal) });

    await useCase.execute({ repository: REPOSITORY, loadCredential, now: NOW });

    const stored = await webhooks.findByProjectId(PROJECT_ID);
    expect(stored?.failureReason).toBe('provider_rejected');
    expect(stored?.failureDetail).toBe('Not an allowed webhook destination: URL resolution failed');
  });

  it("keeps the provider's explanation of a refused hook listing", async () => {
    const registrar = new RecordingRegistrar({ ok: true, providerHookId: '1' });
    registrar.lookupOutcome = { ok: false, reason: 'insufficient_permission', detail: 'Forbidden' };
    const { useCase, webhooks } = build({ registrar });

    await useCase.execute({ repository: REPOSITORY, loadCredential, now: NOW });

    const read1 = await webhooks.findByProjectId(PROJECT_ID);
    expect(read1?.failureDetail).toBe('Forbidden');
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

  it('records webhooks as disabled once when a connection and a sweep get there together', async () => {
    const webhooks = new InMemoryRepositoryWebhookRepository();
    // The real table refuses a second record for the project; a save would surface that as a failure.
    const save = jest.spyOn(webhooks, 'save');
    const { useCase } = build({ enabled: false, webhooks });

    await Promise.all([
      useCase.execute({ repository: REPOSITORY, loadCredential, now: NOW }),
      useCase.execute({ repository: REPOSITORY, loadCredential, now: NOW }),
    ]);

    expect(save).not.toHaveBeenCalled();
    const recorded = await webhooks.findByProjectId(PROJECT_ID);
    expect(recorded?.failureReason).toBe('webhooks_disabled');
    expect(webhooks.isClaimed(WEBHOOK_ID)).toBe(false);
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

  describe('single-flight registration', () => {
    const CALLBACK = `https://collab.example.com/api/git/webhooks/github/${WEBHOOK_ID.value}`;

    it('creates one hook when two sweeps register the same repository at once', async () => {
      const webhooks = new InMemoryRepositoryWebhookRepository();
      const provider = heldOpen();
      const registrar = new RecordingRegistrar({ ok: true, providerHookId: '77' }, () => provider.answered);
      const first = build({ registrar, webhooks }).useCase;
      const second = build({ registrar, webhooks }).useCase;

      const running = first.execute({ repository: REPOSITORY, loadCredential, now: NOW });
      await new Promise((resolve) => setImmediate(resolve));
      const concurrent = await second.execute({ repository: REPOSITORY, loadCredential, now: NOW });
      provider.answer();
      await running;

      expect(registrar.requests).toHaveLength(1);
      expect(concurrent.success && concurrent.value.status).toBe('PENDING');
      const stored = await webhooks.findByProjectId(PROJECT_ID);
      expect(stored?.status).toBe('ACTIVE');
    });

    it('releases its claim once the registration is recorded, whatever the outcome', async () => {
      for (const outcome of [{ ok: true as const, providerHookId: '1' }, { ok: false as const, reason: 'provider_rejected' as const }, new Error('boom')]) {
        const { useCase, webhooks } = build({ registrar: new RecordingRegistrar(outcome) });
        await useCase.execute({ repository: REPOSITORY, loadCredential, now: NOW });
        expect(webhooks.claimsTaken).toHaveLength(1);
        expect(webhooks.isClaimed(WEBHOOK_ID)).toBe(false);
      }
    });

    it('looks for a hook already delivering to its callback URL before creating one', async () => {
      const registrar = new RecordingRegistrar({ ok: true, providerHookId: '1' });
      const { useCase } = build({ registrar });

      await useCase.execute({ repository: REPOSITORY, loadCredential, now: NOW });

      expect(registrar.lookups).toEqual([{ remoteUrl: REMOTE_URL, callbackUrl: CALLBACK, credential: CREDENTIAL }]);
      expect(registrar.requests).toHaveLength(1);
    });

    it('adopts a hook an earlier, crashed attempt created instead of creating another, and deletes extra strays', async () => {
      const webhooks = new InMemoryRepositoryWebhookRepository();
      await webhooks.save(RepositoryWebhook.pending(WEBHOOK_ID, PROJECT_ID, REPOSITORY_ID, GitProvider.create('github')), 'kept-secret');
      const registrar = new RecordingRegistrar({ ok: true, providerHookId: 'never' });
      registrar.lookupOutcome = { ok: true, providerHookIds: ['41', '42'] };
      const { useCase } = build({ registrar, webhooks });

      const result = await useCase.execute({ repository: REPOSITORY, loadCredential, now: NOW });

      expect(registrar.requests).toHaveLength(0);
      expect(result.success && result.value.providerHookId).toBe('41');
      expect(result.success && result.value.status).toBe('ACTIVE');
      expect(registrar.deletions).toEqual([{ remoteUrl: REMOTE_URL, providerHookId: '42', credential: CREDENTIAL }]);
      expect(await webhooks.loadSecret(WEBHOOK_ID)).toBe('kept-secret');
    });

    it('records why the hooks could not be listed, and creates nothing', async () => {
      const registrar = new RecordingRegistrar({ ok: true, providerHookId: '1' });
      registrar.lookupOutcome = { ok: false, reason: 'insufficient_permission' };
      const { useCase, webhooks } = build({ registrar });

      await useCase.execute({ repository: REPOSITORY, loadCredential, now: NOW });

      expect(registrar.requests).toHaveLength(0);
      const stored = await webhooks.findByProjectId(PROJECT_ID);
      expect(stored?.failureReason).toBe('insufficient_permission');
    });
    it('creates nothing when the provider has more hooks than can be checked for a duplicate', async () => {
      const registrar = new RecordingRegistrar({ ok: true, providerHookId: '1' });
      registrar.lookupOutcome = { ok: false, reason: 'too_many_hooks' };
      const { useCase, webhooks } = build({ registrar });

      await useCase.execute({ repository: REPOSITORY, loadCredential, now: NOW });

      expect(registrar.requests).toHaveLength(0);
      const stored = await webhooks.findByProjectId(PROJECT_ID);
      expect(stored?.failureReason).toBe('too_many_hooks');
      expect(stored?.liveUpdateModeAt(NOW)).toMatchObject({ mode: 'polling', reason: 'too_many_hooks' });
    });
  });

  describe('verifying an active hook still exists', () => {
    const VERIFY_MS = 3_600_000;

    it('does not ask the provider before the verification interval has passed', async () => {
      const registrar = new RecordingRegistrar({ ok: true, providerHookId: '6' });
      const { useCase } = build({ registrar, webhooks: await activeWebhooks(), verifyIntervalMs: VERIFY_MS });

      await useCase.execute({ repository: REPOSITORY, loadCredential, now: new Date(NOW.getTime() + VERIFY_MS - 1) });

      expect(registrar.verifications).toHaveLength(0);
    });

    it('records the check when the provider still has the hook, and registers nothing', async () => {
      const webhooks = await activeWebhooks();
      const registrar = new RecordingRegistrar({ ok: true, providerHookId: '6' });
      const { useCase } = build({ registrar, webhooks, verifyIntervalMs: VERIFY_MS });
      const later = new Date(NOW.getTime() + VERIFY_MS);

      await useCase.execute({ repository: REPOSITORY, loadCredential, now: later });

      expect(registrar.verifications).toEqual([{ remoteUrl: REMOTE_URL, providerHookId: '5', credential: CREDENTIAL }]);
      expect(registrar.requests).toHaveLength(0);
      const stored = await webhooks.findByProjectId(PROJECT_ID);
      expect(stored?.status).toBe('ACTIVE');
      expect(stored?.lastVerifiedAt).toEqual(later);
      expect(webhooks.isClaimed(WEBHOOK_ID)).toBe(false);
    });

    it('marks a hook deleted on the provider as missing, then registers a new one on the next sweep', async () => {
      const webhooks = await activeWebhooks();
      const registrar = new RecordingRegistrar({ ok: true, providerHookId: '6' });
      registrar.verificationOutcome = { ok: true, exists: false };
      const { useCase } = build({ registrar, webhooks, verifyIntervalMs: VERIFY_MS });
      const later = new Date(NOW.getTime() + VERIFY_MS);

      const checked = await useCase.execute({ repository: REPOSITORY, loadCredential, now: later });
      expect(checked.success && checked.value.failureReason).toBe('hook_missing');
      expect(checked.success && checked.value.liveUpdateModeAt(later)).toMatchObject({ mode: 'polling', reason: 'hook_missing' });
      expect(registrar.requests).toHaveLength(0);

      await useCase.execute({ repository: REPOSITORY, loadCredential, now: new Date(later.getTime() + 1) });
      expect(registrar.requests.map((request) => request.secret)).toEqual(['kept-secret']);
      const stored = await webhooks.findByProjectId(PROJECT_ID);
      expect(stored?.providerHookId).toBe('6');
    });

    it('leaves the hook active when the provider cannot be asked, and waits a full interval before asking again', async () => {
      const webhooks = await activeWebhooks();
      const registrar = new RecordingRegistrar({ ok: true, providerHookId: '6' });
      registrar.verificationOutcome = { ok: false, reason: 'provider_unreachable' };
      const { useCase } = build({ registrar, webhooks, verifyIntervalMs: VERIFY_MS });
      const later = new Date(NOW.getTime() + VERIFY_MS);

      await useCase.execute({ repository: REPOSITORY, loadCredential, now: later });
      await useCase.execute({ repository: REPOSITORY, loadCredential, now: new Date(later.getTime() + 1) });

      expect(registrar.verifications).toHaveLength(1);
      const stored = await webhooks.findByProjectId(PROJECT_ID);
      expect(stored?.status).toBe('ACTIVE');
    });

    it('skips the check while another process holds the claim', async () => {
      const webhooks = await activeWebhooks();
      const stored = await webhooks.findByProjectId(PROJECT_ID);
      if (stored === null) throw new Error('seeded webhook missing');
      const later = new Date(NOW.getTime() + VERIFY_MS);
      await webhooks.claimRegistration(stored, new Date(later.getTime() + 60_000), later);
      const registrar = new RecordingRegistrar({ ok: true, providerHookId: '6' });
      const { useCase } = build({ registrar, webhooks, verifyIntervalMs: VERIFY_MS });

      await useCase.execute({ repository: REPOSITORY, loadCredential, now: later });

      expect(registrar.verifications).toHaveLength(0);
    });
  });
});
