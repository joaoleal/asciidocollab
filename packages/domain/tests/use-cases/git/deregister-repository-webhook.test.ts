import { DeregisterRepositoryWebhookUseCase } from '../../../src/use-cases/git/deregister-repository-webhook';
import { RepositoryWebhook } from '../../../src/entities/repository-webhook';
import { GitRepository } from '../../../src/entities/git-repository';
import { RepositoryWebhookId } from '../../../src/value-objects/ids/repository-webhook-id';
import { GitRepositoryId } from '../../../src/value-objects/ids/git-repository-id';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { GitProvider } from '../../../src/value-objects/project/git-provider';
import type {
  RepositoryWebhookRegistrar,
  WebhookDeregistrationOutcome,
  WebhookDeregistrationRequest,
} from '../../../src/ports/git/repository-webhook-registrar';
import { InMemoryRepositoryWebhookRepository } from '../../ports/git/in-memory-repository-webhook-repository';

const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440000');
const REPOSITORY_ID = GitRepositoryId.create('550e8400-e29b-41d4-a716-446655440099');
const WEBHOOK_ID = RepositoryWebhookId.create('550e8400-e29b-41d4-a716-446655440010');
const AT = new Date('2026-12-01T10:00:00Z');
const REPOSITORY = new GitRepository(REPOSITORY_ID, PROJECT_ID, GitProvider.create('github'), 'https://github.com/o/r.git', 'ref');
const CREDENTIAL = { token: 't', accountUsername: null };

class RecordingRegistrar implements RepositoryWebhookRegistrar {
  readonly requests: WebhookDeregistrationRequest[] = [];
  constructor(private readonly outcome: WebhookDeregistrationOutcome) {}
  async register(): Promise<never> {
    throw new Error('not expected');
  }
  async deregister(request: WebhookDeregistrationRequest): Promise<WebhookDeregistrationOutcome> {
    this.requests.push(request);
    return this.outcome;
  }
  async findHooks(): Promise<never> {
    throw new Error('not expected');
  }
  async verify(): Promise<never> {
    throw new Error('not expected');
  }
}

const DEREGISTERED: WebhookDeregistrationOutcome = { ok: true };

async function build(webhook: RepositoryWebhook | null, outcome: WebhookDeregistrationOutcome = DEREGISTERED) {
  const webhooks = new InMemoryRepositoryWebhookRepository();
  if (webhook) await webhooks.save(webhook, 'secret');
  const registrar = new RecordingRegistrar(outcome);
  const useCase = new DeregisterRepositoryWebhookUseCase(webhooks, { forProvider: () => registrar });
  return { useCase, webhooks, registrar };
}

const pending = RepositoryWebhook.pending(WEBHOOK_ID, PROJECT_ID, REPOSITORY_ID, GitProvider.create('github'));

describe('DeregisterRepositoryWebhookUseCase', () => {
  it('deletes an active hook from the provider and forgets it', async () => {
    const { useCase, webhooks, registrar } = await build(pending.activated('77', AT));

    const result = await useCase.execute({ repository: REPOSITORY, credential: CREDENTIAL });

    expect(result).toEqual({ success: true, value: { deregistered: true } });
    expect(registrar.requests).toEqual([
      { remoteUrl: 'https://github.com/o/r.git', providerHookId: '77', credential: CREDENTIAL },
    ]);
    expect(await webhooks.findByProjectId(PROJECT_ID)).toBeNull();
  });

  it('forgets the record even when the provider refuses, reporting nothing was deregistered', async () => {
    const { useCase, webhooks } = await build(pending.activated('77', AT), { ok: false, reason: 'insufficient_permission' });
    const result = await useCase.execute({ repository: REPOSITORY, credential: CREDENTIAL });
    expect(result).toEqual({ success: true, value: { deregistered: false } });
    expect(await webhooks.findByProjectId(PROJECT_ID)).toBeNull();
  });

  it('does not contact the provider for a webhook that never registered', async () => {
    const { useCase, registrar } = await build(pending.failed('provider_unreachable', AT));
    const result = await useCase.execute({ repository: REPOSITORY, credential: CREDENTIAL });
    expect(result).toEqual({ success: true, value: { deregistered: false } });
    expect(registrar.requests).toHaveLength(0);
  });

  it('does not contact the provider without a credential', async () => {
    const { useCase, registrar } = await build(pending.activated('77', AT));
    await useCase.execute({ repository: REPOSITORY, credential: null });
    expect(registrar.requests).toHaveLength(0);
  });

  it('is a no-op for a repository without a webhook', async () => {
    const { useCase } = await build(null);
    expect(await useCase.execute({ repository: REPOSITORY, credential: CREDENTIAL })).toEqual({
      success: true,
      value: { deregistered: false },
    });
  });
});
