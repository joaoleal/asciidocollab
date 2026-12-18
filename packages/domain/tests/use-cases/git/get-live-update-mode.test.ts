import { GetLiveUpdateModeUseCase } from '../../../src/use-cases/git/get-live-update-mode';
import { MISSED_DELIVERY_GRACE_MS, RepositoryWebhook } from '../../../src/entities/repository-webhook';
import { GitRepository } from '../../../src/entities/git-repository';
import { RepositoryWebhookId } from '../../../src/value-objects/ids/repository-webhook-id';
import { GitRepositoryId } from '../../../src/value-objects/ids/git-repository-id';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { GitProvider } from '../../../src/value-objects/project/git-provider';
import { RepositoryNotConnectedError } from '../../../src/errors/git/repository-not-connected';
import { InMemoryRepositoryWebhookRepository } from '../../ports/git/in-memory-repository-webhook-repository';
import { InMemoryGitRepositoryRepository } from '../../ports/project/in-memory-git-repository.repository';

const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440000');
const REPOSITORY_ID = GitRepositoryId.create('550e8400-e29b-41d4-a716-446655440099');
const WEBHOOK_ID = RepositoryWebhookId.create('550e8400-e29b-41d4-a716-446655440010');
const AT = new Date('2026-12-01T10:00:00Z');

async function harness(webhook: RepositoryWebhook | null, connected = true, now = AT) {
  const repositories = new InMemoryGitRepositoryRepository();
  if (connected) {
    await repositories.save(
      new GitRepository(REPOSITORY_ID, PROJECT_ID, GitProvider.create('gitlab'), 'https://gitlab.com/g/p.git', 'ref'),
    );
  }
  const webhooks = new InMemoryRepositoryWebhookRepository();
  if (webhook) await webhooks.save(webhook);
  return new GetLiveUpdateModeUseCase(repositories, webhooks, () => now);
}

const pending = RepositoryWebhook.pending(WEBHOOK_ID, PROJECT_ID, REPOSITORY_ID, GitProvider.create('gitlab'));

describe('GetLiveUpdateModeUseCase', () => {
  const quiet = { delivery: null, failureDetail: null, lastDeliveryAt: null };

  it('reports webhook mode with the provider for an active webhook, waiting for its first delivery', async () => {
    const useCase = await harness(pending.activated('9', AT));
    const result = await useCase.execute({ projectId: PROJECT_ID });
    expect(result).toEqual({
      success: true,
      value: { mode: 'webhook', reason: null, delivery: 'awaiting_first', failureDetail: null, lastDeliveryAt: null, provider: 'gitlab' },
    });
  });

  it('reports a missed delivery only once its grace has passed on the clock it is given', async () => {
    const missedAt = new Date(AT.getTime() + 1000);
    const webhook = pending.activated('9', AT).withDelivery(AT, false).withMissedDelivery(missedAt);
    const early = await harness(webhook, true, new Date(missedAt.getTime() + 1000));
    const late = await harness(webhook, true, new Date(missedAt.getTime() + MISSED_DELIVERY_GRACE_MS));
    const earlyResult = await early.execute({ projectId: PROJECT_ID });
    const lateResult = await late.execute({ projectId: PROJECT_ID });
    expect(earlyResult.success && earlyResult.value.delivery).toBe('arriving');
    expect(lateResult.success && lateResult.value.delivery).toBe('missed');
  });

  it("passes on the provider's explanation of a refused registration", async () => {
    const useCase = await harness(pending.failed('provider_rejected', AT, 'Not an allowed webhook destination'));
    const result = await useCase.execute({ projectId: PROJECT_ID });
    expect(result.success && result.value.failureDetail).toBe('Not an allowed webhook destination');
  });

  it('reports polling while pending, including when no registration was ever recorded', async () => {
    for (const webhook of [pending, null]) {
      const useCase = await harness(webhook);
    const result = await useCase.execute({ projectId: PROJECT_ID });
      expect(result).toEqual({ success: true, value: { mode: 'polling', reason: 'pending', ...quiet, provider: 'gitlab' } });
    }
  });

  it('reports polling with the reason a registration failed', async () => {
    const useCase = await harness(pending.failed('insufficient_permission', AT));
    const result = await useCase.execute({ projectId: PROJECT_ID });
    expect(result).toEqual({
      success: true,
      value: { mode: 'polling', reason: 'insufficient_permission', ...quiet, provider: 'gitlab' },
    });
  });

  it('refuses a project with no connected repository', async () => {
    const useCase = await harness(null, false);
    const result = await useCase.execute({ projectId: PROJECT_ID });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(RepositoryNotConnectedError);
  });
});
