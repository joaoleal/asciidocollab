// Requires a live Postgres via testcontainers (see helpers/prisma-test-container.ts). The helper's
// `prisma db push --accept-data-loss` is refused by Prisma's AI-agent guard when an agent runs it,
// so this suite runs in CI and from a human-driven `pnpm gate`. The runnable equivalent — the same
// behaviors against a fake row store — is prisma-repository-webhook.repository.unit.test.ts; this
// one additionally proves the real table, its unique keys and the cascade from GitRepository.
import { GitProvider, GitRepository, GitRepositoryId, RepositoryWebhook, RepositoryWebhookId } from '@asciidocollab/domain';
import { PrismaClient } from '@prisma/client';
import { PrismaRepositoryWebhookRepository } from '../../../src/persistence/git/prisma-repository-webhook.repository';
import { PrismaGitRepositoryRepository } from '../../../src/persistence/project/prisma-git-repository.repository';
import { PrismaProjectRepository } from '../../../src/persistence/project/prisma-project.repository';
import { SessionEncryption } from '../../../src/services/session-encryption';
import { startTestContainer, stopTestContainer, TestContainer } from '../../helpers/prisma-test-container';
import { createTestProject } from '../../helpers/test-data';

const KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const AT = new Date('2026-12-01T10:00:00Z');

describe('PrismaRepositoryWebhookRepository (database)', () => {
  let container: TestContainer;
  let client: PrismaClient;
  let webhooks: PrismaRepositoryWebhookRepository;

  beforeAll(async () => {
    container = await startTestContainer();
    client = container.client;
    webhooks = new PrismaRepositoryWebhookRepository(client.gitRepositoryWebhook, new SessionEncryption({ encryptionKey: KEY }));
  });

  afterAll(async () => {
    await stopTestContainer(container);
  });

  beforeEach(async () => {
    await client.gitRepositoryWebhook.deleteMany();
    await client.gitRepository.deleteMany();
    await client.project.deleteMany();
  });

  async function connectedRepository(): Promise<GitRepository> {
    const project = createTestProject();
    await new PrismaProjectRepository(client).save(project);
    const repository = new GitRepository(
      GitRepositoryId.create('550e8400-e29b-41d4-a716-446655440099'),
      project.id,
      GitProvider.create('gitlab'),
      'https://gitlab.com/group/project.git',
      project.id.value,
    );
    await new PrismaGitRepositoryRepository(client).save(repository);
    return repository;
  }

  it('persists a webhook, its encrypted secret and its deliveries', async () => {
    const repository = await connectedRepository();
    const id = RepositoryWebhookId.create('550e8400-e29b-41d4-a716-446655440010');
    await webhooks.save(RepositoryWebhook.pending(id, repository.projectId, repository.id, repository.provider), 'secret');
    await webhooks.save(RepositoryWebhook.pending(id, repository.projectId, repository.id, repository.provider).activated('5', AT));
    await webhooks.recordDelivery(id, AT, true);

    const found = await webhooks.findByProjectId(repository.projectId);
    expect(found?.status).toBe('ACTIVE');
    expect(found?.refreshRequestedAt).toEqual(AT);
    expect(await webhooks.loadSecret(id)).toBe('secret');
    const row = await client.gitRepositoryWebhook.findUnique({ where: { id: id.value } });
    expect(row?.encryptedSecret).not.toBe('secret');
  });

  it('is removed with the repository link it belongs to', async () => {
    const repository = await connectedRepository();
    const id = RepositoryWebhookId.create('550e8400-e29b-41d4-a716-446655440010');
    await webhooks.save(RepositoryWebhook.pending(id, repository.projectId, repository.id, repository.provider), 'secret');

    await new PrismaGitRepositoryRepository(client).delete(repository.id);

    expect(await webhooks.findById(id)).toBeNull();
  });
});
