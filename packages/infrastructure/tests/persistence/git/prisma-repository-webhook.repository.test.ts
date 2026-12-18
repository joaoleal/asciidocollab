// Requires a live Postgres via testcontainers (see helpers/prisma-test-container.ts). The helper's
// `prisma db push --accept-data-loss` is refused by Prisma's AI-agent guard when an agent runs it,
// so this suite runs in CI and from a human-driven `pnpm gate`. The runnable equivalent — the same
// behaviors against a fake row store — is prisma-repository-webhook.repository.unit.test.ts; this
// one additionally proves the real table, its unique keys and the cascade from GitRepository.
import { GitProvider, GitRepository, GitRepositoryId, RepositoryNotConnectedError, RepositoryWebhook, RepositoryWebhookId, UserId } from '@asciidocollab/domain';
import { PrismaClient } from '@prisma/client';
import { PrismaRepositoryWebhookRepository } from '../../../src/persistence/git/prisma-repository-webhook.repository';
import { PrismaPendingWebhookDeregistrationRepository } from '../../../src/persistence/git/prisma-pending-webhook-deregistration.repository';
import { PrismaGitCredentialStore } from '../../../src/persistence/git/prisma-git-credential-store';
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
    await client.gitWebhookDeregistration.deleteMany();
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

  it("keeps the provider's explanation of a failed registration, and drops it once registered", async () => {
    const repository = await connectedRepository();
    const id = RepositoryWebhookId.create('550e8400-e29b-41d4-a716-446655440010');
    const pending = RepositoryWebhook.pending(id, repository.projectId, repository.id, repository.provider);
    await webhooks.save(pending.failed('provider_rejected', AT, 'Not an allowed webhook destination: URL resolution failed'), 'secret');

    const read1 = await webhooks.findById(id);
    expect(read1?.failureDetail).toBe('Not an allowed webhook destination: URL resolution failed');

    await webhooks.save(pending.activated('5', AT));
    const read2 = await webhooks.findById(id);
    expect(read2?.failureDetail).toBeNull();
  });

  it('records a missed delivery on an active webhook only, and no registration save reverts it', async () => {
    const repository = await connectedRepository();
    const id = RepositoryWebhookId.create('550e8400-e29b-41d4-a716-446655440010');
    const pending = RepositoryWebhook.pending(id, repository.projectId, repository.id, repository.provider);
    await webhooks.save(pending, 'secret');
    const seenAt = new Date(AT.getTime() + 60_000);

    await webhooks.recordMissedDelivery(id, seenAt);
    const read3 = await webhooks.findById(id);
    expect(read3?.missedDeliveryAt).toBeNull();

    const active = pending.activated('5', AT);
    await webhooks.save(active);
    await webhooks.recordMissedDelivery(id, seenAt);
    await webhooks.save(active.verified(new Date(seenAt.getTime() + 1)));

    const read4 = await webhooks.findById(id);
    expect(read4?.missedDeliveryAt).toEqual(seenAt);
  });

  it('reports the link as not connected when it was deleted before the webhook was recorded', async () => {
    const repository = await connectedRepository();
    await new PrismaGitRepositoryRepository(client).delete(repository.id);
    const pending = RepositoryWebhook.pending(
      RepositoryWebhookId.create('550e8400-e29b-41d4-a716-446655440010'),
      repository.projectId,
      repository.id,
      repository.provider,
    );

    await expect(webhooks.save(pending)).rejects.toBeInstanceOf(RepositoryNotConnectedError);
    await expect(webhooks.claimRegistration(pending, new Date(Date.now() + 1000), new Date())).rejects.toBeInstanceOf(RepositoryNotConnectedError);
  });

  it('is removed with the repository link it belongs to', async () => {
    const repository = await connectedRepository();
    const id = RepositoryWebhookId.create('550e8400-e29b-41d4-a716-446655440010');
    await webhooks.save(RepositoryWebhook.pending(id, repository.projectId, repository.id, repository.provider), 'secret');

    await new PrismaGitRepositoryRepository(client).delete(repository.id);

    expect(await webhooks.findById(id)).toBeNull();
  });

  it('grants one registration claim among concurrent contenders, creating the record exactly once', async () => {
    const repository = await connectedRepository();
    const contenders = ['550e8400-e29b-41d4-a716-446655440010', '550e8400-e29b-41d4-a716-446655440011', '550e8400-e29b-41d4-a716-446655440012'];
    const until = new Date(Date.now() + 300_000);

    const tokens = await Promise.all(
      contenders.map((id) =>
        webhooks.claimRegistration(
          RepositoryWebhook.pending(RepositoryWebhookId.create(id), repository.projectId, repository.id, repository.provider),
          until,
          new Date(),
        ),
      ),
    );

    expect(tokens.filter((token) => token !== null)).toHaveLength(1);
    expect(await client.gitRepositoryWebhook.count()).toBe(1);
  });

  it('keeps a pending deregistration recorded before the project deletion cascades its webhook and credential away', async () => {
    const encryption = new SessionEncryption({ encryptionKey: KEY });
    const repository = await connectedRepository();
    await new PrismaGitCredentialStore(client, encryption).save(repository.projectId, {
      token: 'glpat-token',
      provider: repository.provider,
      createdByUserId: UserId.create('550e8400-e29b-41d4-a716-446655440001'),
    });
    const id = RepositoryWebhookId.create('550e8400-e29b-41d4-a716-446655440010');
    await webhooks.save(RepositoryWebhook.pending(id, repository.projectId, repository.id, repository.provider).activated('5', AT), 'secret');
    const pending = new PrismaPendingWebhookDeregistrationRepository(client, encryption);

    expect(await pending.recordForProject(repository.projectId, AT)).toBe(true);
    await client.project.delete({ where: { id: repository.projectId.value } });

    const [due] = await pending.findDue(AT, 10);
    expect(due.providerHookId).toBe('5');
    expect(due.remoteUrl).toBe('https://gitlab.com/group/project.git');
    const credential = await pending.loadCredential(due.id);
    expect(credential?.token).toBe('glpat-token');
  });
});
