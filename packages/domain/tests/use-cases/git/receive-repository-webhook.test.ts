import { ReceiveRepositoryWebhookUseCase } from '../../../src/use-cases/git/receive-repository-webhook';
import { RepositoryWebhook } from '../../../src/entities/repository-webhook';
import { GitRepository } from '../../../src/entities/git-repository';
import { RepositoryWebhookId } from '../../../src/value-objects/ids/repository-webhook-id';
import { GitRepositoryId } from '../../../src/value-objects/ids/git-repository-id';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { GitProvider } from '../../../src/value-objects/project/git-provider';
import { WebhookDeliveryRejectedError } from '../../../src/errors/git/webhook-delivery-rejected';
import type {
  WebhookDelivery,
  WebhookEvent,
  WebhookProviderAdapter,
  WebhookProviderAdapterRegistry,
} from '../../../src/ports/git/webhook-delivery';
import { InMemoryRepositoryWebhookRepository } from '../../ports/git/in-memory-repository-webhook-repository';
import { InMemoryGitRepositoryRepository } from '../../ports/project/in-memory-git-repository.repository';

const WEBHOOK_ID = '550e8400-e29b-41d4-a716-446655440010';
const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440000');
const REPOSITORY_ID = GitRepositoryId.create('550e8400-e29b-41d4-a716-446655440099');
const SECRET = 'shared-secret';
const RECEIVED_AT = new Date('2026-12-01T10:00:00Z');

/** A provider adapter whose verifier accepts exactly the delivery carrying `x-secret: <secret>`. */
function adapterReporting(event: WebhookEvent): WebhookProviderAdapter {
  return {
    verifier: { verify: (delivery: WebhookDelivery, secret: string) => delivery.headers['x-secret'] === secret },
    parser: { parse: () => event },
  };
}

function registryWith(provider: string, adapter: WebhookProviderAdapter): WebhookProviderAdapterRegistry {
  return { forProvider: (candidate) => (candidate.value === provider ? adapter : undefined) };
}

function signed(secret = SECRET): WebhookDelivery {
  return { headers: { 'x-secret': secret }, rawBody: new Uint8Array() };
}

async function harness(event: WebhookEvent, status: 'ACTIVE' | 'PENDING' = 'ACTIVE') {
  const webhooks = new InMemoryRepositoryWebhookRepository();
  const repositories = new InMemoryGitRepositoryRepository();
  await repositories.save(
    new GitRepository(REPOSITORY_ID, PROJECT_ID, GitProvider.create('github'), 'https://github.com/o/r.git', 'ref', 'main'),
  );
  const pending = RepositoryWebhook.pending(
    RepositoryWebhookId.create(WEBHOOK_ID),
    PROJECT_ID,
    REPOSITORY_ID,
    GitProvider.create('github'),
  );
  await webhooks.save(status === 'ACTIVE' ? pending.activated('7', RECEIVED_AT) : pending, SECRET);
  const useCase = new ReceiveRepositoryWebhookUseCase(webhooks, repositories, registryWith('github', adapterReporting(event)));
  return { useCase, webhooks };
}

async function readWebhook(webhooks: InMemoryRepositoryWebhookRepository): Promise<RepositoryWebhook | null> {
  return webhooks.findById(RepositoryWebhookId.create(WEBHOOK_ID));
}

describe('ReceiveRepositoryWebhookUseCase', () => {
  it('requests a refresh for a verified push to the tracked branch', async () => {
    const { useCase, webhooks } = await harness({ kind: 'push', refs: ['refs/heads/main'] });

    const result = await useCase.execute({ provider: 'github', webhookId: WEBHOOK_ID, delivery: signed(), receivedAt: RECEIVED_AT });

    expect(result).toEqual({ success: true, value: { outcome: 'refresh_requested' } });
    const webhook1 = await readWebhook(webhooks);
    expect(webhook1?.refreshRequestedAt).toEqual(RECEIVED_AT);
  });

  it('requests a refresh for a verified push whose refs could not be read', async () => {
    const { useCase } = await harness({ kind: 'push', refs: null });
    const result = await useCase.execute({ provider: 'github', webhookId: WEBHOOK_ID, delivery: signed(), receivedAt: RECEIVED_AT });
    expect(result).toEqual({ success: true, value: { outcome: 'refresh_requested' } });
  });

  it('records but ignores a push to a branch the project does not track', async () => {
    const { useCase, webhooks } = await harness({ kind: 'push', refs: ['refs/heads/feature', 'refs/tags/main'] });

    const result = await useCase.execute({ provider: 'github', webhookId: WEBHOOK_ID, delivery: signed(), receivedAt: RECEIVED_AT });

    expect(result).toEqual({ success: true, value: { outcome: 'ignored' } });
    const webhook = await readWebhook(webhooks);
    expect(webhook?.lastDeliveryAt).toEqual(RECEIVED_AT);
    expect(webhook?.refreshRequestedAt).toBeNull();
  });

  it('acknowledges a ping without requesting a refresh', async () => {
    const { useCase, webhooks } = await harness({ kind: 'ping' });
    const result = await useCase.execute({ provider: 'github', webhookId: WEBHOOK_ID, delivery: signed(), receivedAt: RECEIVED_AT });
    expect(result).toEqual({ success: true, value: { outcome: 'acknowledged' } });
    const webhook2 = await readWebhook(webhooks);
    expect(webhook2?.refreshRequestedAt).toBeNull();
  });

  it('accepts a verified delivery while the registration is still being recorded', async () => {
    const { useCase } = await harness({ kind: 'ping' }, 'PENDING');
    const result = await useCase.execute({ provider: 'github', webhookId: WEBHOOK_ID, delivery: signed(), receivedAt: RECEIVED_AT });
    expect(result.success).toBe(true);
  });

  it.each([
    ['a signature made with another secret', 'github', WEBHOOK_ID, signed('wrong')],
    ['an unknown webhook id', 'github', '550e8400-e29b-41d4-a716-446655440011', signed()],
    ['a malformed webhook id', 'github', 'not-a-uuid', signed()],
    ['a provider other than the webhook was registered with', 'gitlab', WEBHOOK_ID, signed()],
    ['a provider name no provider has', 'sourceforge', WEBHOOK_ID, signed()],
  ])('rejects %s with one indistinguishable error and records nothing', async (_label, provider, webhookId, delivery) => {
    const { useCase, webhooks } = await harness({ kind: 'push', refs: ['refs/heads/main'] });

    const result = await useCase.execute({ provider, webhookId, delivery, receivedAt: RECEIVED_AT });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(WebhookDeliveryRejectedError);
    const webhook3 = await readWebhook(webhooks);
    expect(webhook3?.lastDeliveryAt).toBeNull();
  });

  it('rejects a delivery for a webhook whose secret is gone', async () => {
    const webhooks = new InMemoryRepositoryWebhookRepository();
    await webhooks.save(
      RepositoryWebhook.pending(RepositoryWebhookId.create(WEBHOOK_ID), PROJECT_ID, REPOSITORY_ID, GitProvider.create('github')),
    );
    const useCase = new ReceiveRepositoryWebhookUseCase(
      webhooks,
      new InMemoryGitRepositoryRepository(),
      registryWith('github', adapterReporting({ kind: 'ping' })),
    );
    const result = await useCase.execute({ provider: 'github', webhookId: WEBHOOK_ID, delivery: signed(''), receivedAt: RECEIVED_AT });
    expect(result.success).toBe(false);
  });

  it('ignores a verified push once the repository link is gone', async () => {
    const webhooks = new InMemoryRepositoryWebhookRepository();
    await webhooks.save(
      RepositoryWebhook.pending(RepositoryWebhookId.create(WEBHOOK_ID), PROJECT_ID, REPOSITORY_ID, GitProvider.create('github')),
      SECRET,
    );
    const useCase = new ReceiveRepositoryWebhookUseCase(
      webhooks,
      new InMemoryGitRepositoryRepository(),
      registryWith('github', adapterReporting({ kind: 'push', refs: ['refs/heads/main'] })),
    );
    const result = await useCase.execute({ provider: 'github', webhookId: WEBHOOK_ID, delivery: signed(), receivedAt: RECEIVED_AT });
    expect(result).toEqual({ success: true, value: { outcome: 'ignored' } });
  });
});
