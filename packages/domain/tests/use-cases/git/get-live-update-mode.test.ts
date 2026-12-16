import { GetLiveUpdateModeUseCase } from '../../../src/use-cases/git/get-live-update-mode';
import { RepositoryWebhook } from '../../../src/entities/repository-webhook';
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

async function harness(webhook: RepositoryWebhook | null, connected = true) {
  const repositories = new InMemoryGitRepositoryRepository();
  if (connected) {
    await repositories.save(
      new GitRepository(REPOSITORY_ID, PROJECT_ID, GitProvider.create('gitlab'), 'https://gitlab.com/g/p.git', 'ref'),
    );
  }
  const webhooks = new InMemoryRepositoryWebhookRepository();
  if (webhook) await webhooks.save(webhook);
  return new GetLiveUpdateModeUseCase(repositories, webhooks);
}

const pending = RepositoryWebhook.pending(WEBHOOK_ID, PROJECT_ID, REPOSITORY_ID, GitProvider.create('gitlab'));

describe('GetLiveUpdateModeUseCase', () => {
  it('reports webhook mode with the provider for an active webhook', async () => {
    const useCase = await harness(pending.activated('9', AT));
    const result = await useCase.execute({ projectId: PROJECT_ID });
    expect(result).toEqual({ success: true, value: { mode: 'webhook', reason: null, provider: 'gitlab' } });
  });

  it('reports polling while pending, including when no registration was ever recorded', async () => {
    for (const webhook of [pending, null]) {
      const useCase = await harness(webhook);
    const result = await useCase.execute({ projectId: PROJECT_ID });
      expect(result).toEqual({ success: true, value: { mode: 'polling', reason: 'pending', provider: 'gitlab' } });
    }
  });

  it('reports polling with the reason a registration failed', async () => {
    const useCase = await harness(pending.failed('insufficient_permission', AT));
    const result = await useCase.execute({ projectId: PROJECT_ID });
    expect(result).toEqual({
      success: true,
      value: { mode: 'polling', reason: 'insufficient_permission', provider: 'gitlab' },
    });
  });

  it('refuses a project with no connected repository', async () => {
    const useCase = await harness(null, false);
    const result = await useCase.execute({ projectId: PROJECT_ID });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(RepositoryNotConnectedError);
  });
});
