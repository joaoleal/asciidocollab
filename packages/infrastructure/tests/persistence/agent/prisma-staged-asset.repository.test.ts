import { randomUUID } from 'node:crypto';
import { AgentGrantId, ProjectId, STAGED_ASSET_LIFETIME_MS, StagedAsset, StagedAssetId } from '@asciidocollab/domain';
import { PrismaStagedAssetRepository } from '../../../src/persistence/agent/prisma-staged-asset.repository';
import { PrismaProjectRepository } from '../../../src/persistence/project/prisma-project.repository';
import { PrismaUserRepository } from '../../../src/persistence/user/prisma-user.repository';
import { startTestContainer, stopTestContainer, TestContainer } from '../../helpers/prisma-test-container';
import { createTestProject, createTestUser } from '../../helpers/test-data';

let container: TestContainer;

beforeAll(async () => {
  container = await startTestContainer();
});

afterAll(async () => {
  await stopTestContainer(container);
});

const NOW = new Date('2026-12-22T10:00:00.000Z');

/** Seeds a project, a user, a client and a grant, as a staged file needs. */
async function seed(): Promise<{ projectId: ProjectId; grantId: AgentGrantId }> {
  const prisma = container.client;
  const user = createTestUser();
  await new PrismaUserRepository(prisma).save(user);
  const project = createTestProject();
  await new PrismaProjectRepository(prisma).save(project);
  const client = await prisma.agentClient.create({ data: { clientId: randomUUID(), name: 'Agent', createdVia: 'ADMIN', state: 'APPROVED' } });
  const grant = await prisma.agentGrant.create({
    data: { userId: user.id.value, agentClientId: client.id, expiresAt: new Date(NOW.getTime() + 86_400_000), quotas: {} },
  });
  return { projectId: project.id, grantId: AgentGrantId.create(grant.id) };
}

/** A staged image that expires a day after `createdAt`. */
function staged(projectId: ProjectId, grantId: AgentGrantId, createdAt = NOW): StagedAsset {
  return StagedAsset.create({
    id: StagedAssetId.create(randomUUID()),
    projectId,
    grantId,
    mimeType: 'image/png',
    sizeBytes: 42,
    sha256: 'c'.repeat(64),
    storageKey: randomUUID(),
    expiresAt: new Date(createdAt.getTime() + STAGED_ASSET_LIFETIME_MS),
    createdAt,
  });
}

describe('PrismaStagedAssetRepository', () => {
  it('stores a staged file and finds it only within its project', async () => {
    const repo = new PrismaStagedAssetRepository(container.client);
    const { projectId, grantId } = await seed();
    const asset = staged(projectId, grantId);
    await repo.save(asset);

    const found = await repo.findById(projectId, asset.id);
    expect(found?.storageKey).toBe(asset.storageKey);
    expect(found?.sizeBytes).toBe(42);
    expect(found?.expiresAt).toEqual(asset.expiresAt);
    expect(await repo.findById(ProjectId.create(randomUUID()), asset.id)).toBeNull();
  });

  it('deletes a staged file once and says what it deleted', async () => {
    const repo = new PrismaStagedAssetRepository(container.client);
    const { projectId, grantId } = await seed();
    const asset = staged(projectId, grantId);
    await repo.save(asset);

    const [first, second] = await Promise.all([repo.delete(asset.id), repo.delete(asset.id)]);
    expect([first, second].filter((deleted) => deleted !== null)).toHaveLength(1);
    expect(await repo.findById(projectId, asset.id)).toBeNull();
  });

  it('expires only the files whose day is over, each by one sweep', async () => {
    const repo = new PrismaStagedAssetRepository(container.client);
    const { projectId, grantId } = await seed();
    const old = staged(projectId, grantId, new Date(NOW.getTime() - STAGED_ASSET_LIFETIME_MS));
    const fresh = staged(projectId, grantId);
    await repo.save(old);
    await repo.save(fresh);

    const [first, second] = await Promise.all([repo.expireBefore(NOW), repo.expireBefore(NOW)]);
    const expired = [...first, ...second].map((asset) => asset.id.value);
    expect(expired).toEqual([old.id.value]);
    expect(await repo.findById(projectId, fresh.id)).not.toBeNull();
  });
});
