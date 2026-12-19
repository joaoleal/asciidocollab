import {
  AuthenticationFailedError,
  DeregisterRepositoryWebhookUseCase,
  EnsureRepositoryWebhookUseCase,
  GitProvider,
  GitRepository,
  GitRepositoryId,
  ProjectId,
  RepositoryWebhook,
  RepositoryWebhookId,
  type RepositoryWebhookRegistrar,
  type WebhookDeregistrationOutcome,
  type WebhookLookupOutcome,
  type WebhookRegistrationOutcome,
  type WebhookVerificationOutcome,
  type WebhookRegistrationRequest,
} from '@asciidocollab/domain';
import { createWebhookReconciler } from '../../src/webhooks/webhook-reconciler.js';
import { createWebhookCleanup } from '../../src/webhooks/webhook-cleanup.js';
import { createDeregisterWebhookOpFunction, withWebhookRearmedOnRotation } from '../../src/webhooks/webhook-op-functions.js';
import { InMemoryRepositoryWebhookRepository } from '../helpers/in-memory-repository-webhook-repository.js';
import { InMemoryGitRepositoryRepository } from '../helpers/in-memory-git-repository-repository.js';

const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440000');
const REPOSITORY = new GitRepository(
  GitRepositoryId.create('550e8400-e29b-41d4-a716-446655440099'),
  PROJECT_ID,
  GitProvider.create('gitlab'),
  'https://gitlab.com/group/project.git',
  'ref',
);
const WEBHOOK_ID = RepositoryWebhookId.create('550e8400-e29b-41d4-a716-446655440010');
const AT = new Date('2026-12-01T10:00:00Z');

/** Records the requests it receives; registers successfully, deregisters successfully. */
class RecordingRegistrar implements RepositoryWebhookRegistrar {
  readonly registrations: WebhookRegistrationRequest[] = [];
  readonly deregistrations: string[] = [];
  async register(request: WebhookRegistrationRequest): Promise<WebhookRegistrationOutcome> {
    this.registrations.push(request);
    return { ok: true, providerHookId: '42' };
  }
  async deregister(request: { providerHookId: string }): Promise<WebhookDeregistrationOutcome> {
    this.deregistrations.push(request.providerHookId);
    return { ok: true };
  }
  async findHooks(): Promise<WebhookLookupOutcome> {
    return { ok: true, providerHookIds: [] };
  }
  async verify(): Promise<WebhookVerificationOutcome> {
    return { ok: true, exists: true };
  }
}

/** Refuses every registration the way Bitbucket refuses a callback URL it cannot resolve. */
class RefusingRegistrar extends RecordingRegistrar {
  override async register(request: WebhookRegistrationRequest): Promise<WebhookRegistrationOutcome> {
    this.registrations.push(request);
    return { ok: false, reason: 'provider_rejected', detail: 'Not an allowed webhook destination: URL resolution failed' };
  }
}

function credentialSource(credential: { token: string; accountUsername: string | null; serverUrl: string | null } | null) {
  const calls: string[] = [];
  return {
    calls,
    async loadDecrypted(projectId: ProjectId) {
      calls.push(projectId.value);
      return credential === null ? null : { ...credential, tokenHint: null };
    },
  };
}

describe('webhook reconciler', () => {
  it('registers through the use case with the decrypted credential', async () => {
    const registrar = new RecordingRegistrar();
    const webhooks = new InMemoryRepositoryWebhookRepository();
    const source = credentialSource({ token: 'tok', accountUsername: null, serverUrl: null });
    const reconciler = createWebhookReconciler({
      ensure: new EnsureRepositoryWebhookUseCase(
        webhooks,
        { forProvider: () => registrar },
        { callbackUrlFor: (provider, id) => `https://x.example/${provider.value}/${id.value}`, retryIntervalMs: 1000 },
      ),
      credentialSource: source,
      now: () => AT,
    });

    await reconciler.reconcile(REPOSITORY);

    expect(registrar.registrations[0].credential).toEqual({ token: 'tok', accountUsername: null, serverUrl: null });
    const recorded = await webhooks.findByProjectId(PROJECT_ID);
    expect(recorded?.status).toBe('ACTIVE');
  });

  it("logs a failed registration with the provider's explanation, and nothing when none was attempted", async () => {
    const refusing = new RefusingRegistrar();
    const warnings: Array<{ object: object; message: string }> = [];
    let clock = AT;
    const reconciler = createWebhookReconciler({
      ensure: new EnsureRepositoryWebhookUseCase(
        new InMemoryRepositoryWebhookRepository(),
        { forProvider: () => refusing },
        { callbackUrlFor: () => 'https://x.example/hook', retryIntervalMs: 60_000 },
      ),
      credentialSource: credentialSource({ token: 'tok', accountUsername: null, serverUrl: null }),
      now: () => clock,
      logger: { warn: (object, message) => warnings.push({ object, message }) },
    });

    await reconciler.reconcile(REPOSITORY);
    clock = new Date(AT.getTime() + 1000);
    await reconciler.reconcile(REPOSITORY);

    expect(warnings).toEqual([
      {
        object: {
          projectId: PROJECT_ID.value,
          provider: 'gitlab',
          reason: 'provider_rejected',
          providerDetail: 'Not an allowed webhook destination: URL resolution failed',
        },
        message: expect.stringMatching(/webhook registration failed/),
      },
    ]);
    expect(JSON.stringify(warnings)).not.toContain('tok');
  });

  it('hands a Data Center registrar the server the connection named', async () => {
    const registrar = new RecordingRegistrar();
    const reconciler = createWebhookReconciler({
      ensure: new EnsureRepositoryWebhookUseCase(
        new InMemoryRepositoryWebhookRepository(),
        { forProvider: () => registrar },
        { callbackUrlFor: () => 'https://x.example/hook', retryIntervalMs: 1000 },
      ),
      credentialSource: credentialSource({ token: 'tok', accountUsername: 'jsmith', serverUrl: 'https://bb.corp.example' }),
      now: () => AT,
    });

    await reconciler.reconcile(REPOSITORY);

    expect(registrar.registrations[0].credential).toEqual({
      token: 'tok',
      accountUsername: 'jsmith',
      serverUrl: 'https://bb.corp.example',
    });
  });

  it('decrypts nothing when there is nothing to do', async () => {
    const webhooks = new InMemoryRepositoryWebhookRepository();
    await webhooks.save(RepositoryWebhook.pending(WEBHOOK_ID, PROJECT_ID, REPOSITORY.id, REPOSITORY.provider).activated('1', AT));
    const source = credentialSource({ token: 'tok', accountUsername: null, serverUrl: null });
    const reconciler = createWebhookReconciler({
      ensure: new EnsureRepositoryWebhookUseCase(webhooks, { forProvider: () => new RecordingRegistrar() }, {
        callbackUrlFor: () => 'https://x.example/hook',
        retryIntervalMs: 1000,
      }),
      credentialSource: source,
    });

    await reconciler.reconcile(REPOSITORY);

    expect(source.calls).toEqual([]);
  });
});

async function buildDeregistration(credential: { token: string; accountUsername: string | null; serverUrl: string | null } | null) {
  const repositories = new InMemoryGitRepositoryRepository();
  await repositories.save(REPOSITORY);
  const webhooks = new InMemoryRepositoryWebhookRepository();
  await webhooks.save(RepositoryWebhook.pending(WEBHOOK_ID, PROJECT_ID, REPOSITORY.id, REPOSITORY.provider).activated('42', AT), 's');
  const registrar = new RecordingRegistrar();
  const deregister = createDeregisterWebhookOpFunction({
    gitRepositoryRepository: repositories,
    credentialSource: credentialSource(credential),
    deregister: new DeregisterRepositoryWebhookUseCase(webhooks, { forProvider: () => registrar }),
  });
  return { deregister, registrar, webhooks };
}

describe('deregister-webhook op function', () => {
  it("deletes the project's hook from its provider with the stored credential", async () => {
    const { deregister, registrar, webhooks } = await buildDeregistration({ token: 'tok', accountUsername: null, serverUrl: null });

    const result = await deregister({ projectId: PROJECT_ID.value });

    expect(result).toEqual({ success: true, value: { deregistered: true } });
    expect(registrar.deregistrations).toEqual(['42']);
    expect(await webhooks.findByProjectId(PROJECT_ID)).toBeNull();
  });

  it('forgets the hook without contacting the provider when no credential is stored', async () => {
    const { deregister, registrar } = await buildDeregistration(null);
    expect(await deregister({ projectId: PROJECT_ID.value })).toEqual({ success: true, value: { deregistered: false } });
    expect(registrar.deregistrations).toEqual([]);
  });

  it('reports nothing deregistered for a project with no repository', async () => {
    const { deregister } = await buildDeregistration({ token: 'tok', accountUsername: null, serverUrl: null });
    expect(await deregister({ projectId: '550e8400-e29b-41d4-a716-446655440001' })).toEqual({
      success: true,
      value: { deregistered: false },
    });
  });
});

describe('re-arming a failed webhook after a credential rotation', () => {
  const request = { projectId: PROJECT_ID.value, actorId: '550e8400-e29b-41d4-a716-446655440002', token: 'new' };

  it('makes a failed registration due at once after a successful rotation', async () => {
    const webhooks = new InMemoryRepositoryWebhookRepository();
    await webhooks.save(RepositoryWebhook.pending(WEBHOOK_ID, PROJECT_ID, REPOSITORY.id, REPOSITORY.provider).failed('insufficient_permission', AT));
    const rotate = withWebhookRearmedOnRotation(async () => ({ success: true, value: { tokenHint: '1234' } }), webhooks);

    const result = await rotate(request);

    expect(result).toEqual({ success: true, value: { tokenHint: '1234' } });
    const rearmed = await webhooks.findByProjectId(PROJECT_ID);
    expect(rearmed?.status).toBe('PENDING');
  });

  it('leaves the webhook alone when the rotation was refused', async () => {
    const webhooks = new InMemoryRepositoryWebhookRepository();
    const failed = RepositoryWebhook.pending(WEBHOOK_ID, PROJECT_ID, REPOSITORY.id, REPOSITORY.provider).failed('insufficient_permission', AT);
    await webhooks.save(failed);
    const rotate = withWebhookRearmedOnRotation(async () => ({ success: false, error: new AuthenticationFailedError() }), webhooks);

    await rotate(request);

    expect(await webhooks.findByProjectId(PROJECT_ID)).toBe(failed);
  });

  it('leaves an active webhook alone after a rotation', async () => {
    const webhooks = new InMemoryRepositoryWebhookRepository();
    const active = RepositoryWebhook.pending(WEBHOOK_ID, PROJECT_ID, REPOSITORY.id, REPOSITORY.provider).activated('1', AT);
    await webhooks.save(active);
    const rotate = withWebhookRearmedOnRotation(async () => ({ success: true, value: { tokenHint: '1234' } }), webhooks);

    await rotate(request);

    expect(await webhooks.findByProjectId(PROJECT_ID)).toBe(active);
  });
});

describe('deleted-project webhook cleanup', () => {
  it('runs the pending-deregistration sweep at the current time', async () => {
    const at: Date[] = [];
    const cleanup = createWebhookCleanup({
      sweep: {
        async execute(now) {
          at.push(now);
          return { success: true, value: { deleted: 0, postponed: 0, dropped: 0 } };
        },
      },
      now: () => AT,
    });

    await cleanup.sweep();

    expect(at).toEqual([AT]);
  });
});
