import { randomUUID } from 'crypto';
import { Asset, AssetRepository, MimeType, UserRepository, ProjectRepository, Project, FileNodeId } from '@asciidocollab/domain';
import { PrismaClient } from '@prisma/client';
import { PrismaAssetRepository } from '../../../src/persistence/file-tree/prisma-asset.repository';
import { PrismaUserRepository } from '../../../src/persistence/user/prisma-user.repository';
import { PrismaProjectRepository } from '../../../src/persistence/project/prisma-project.repository';
import { startTestContainer, stopTestContainer, TestContainer } from '../../helpers/prisma-test-container';
import { createTestUser, createTestProject, createTestAsset } from '../../helpers/test-data';
import { describeAssetRepositoryContract } from '../../../../domain/tests/ports/file-tree/asset-repository.contract';

describe('PrismaAssetRepository', () => {
  let container: TestContainer;
  let client: PrismaClient;
  let repo: AssetRepository;
  let userRepo: UserRepository;
  let projectRepo: ProjectRepository;

  beforeAll(async () => {
    container = await startTestContainer();
    client = container.client;
    repo = new PrismaAssetRepository(client);
    userRepo = new PrismaUserRepository(client);
    projectRepo = new PrismaProjectRepository(client);
  });

  afterAll(async () => {
    await stopTestContainer(container);
  });

  beforeEach(async () => {
    await client.asset.deleteMany();
    await client.fileNode.deleteMany();
    await client.project.deleteMany();
    await client.user.deleteMany();
  });

  it('should save and find an asset by id', async () => {
    const project = await setupProject();
    const { fileNodeId } = await setupFileNode(project.id.value);
    const asset = createTestAsset(fileNodeId);
    await repo.save(asset);

    const found = await repo.findById(asset.id);
    expect(found).not.toBeNull();
    expect(found!.id.value).toBe(asset.id.value);
  });

  it('keeps the digest of the bytes, and a save without one clears it', async () => {
    const project = await setupProject();
    const { fileNodeId } = await setupFileNode(project.id.value);
    const asset = createTestAsset(fileNodeId);
    await repo.save(asset.withSha256('b'.repeat(64)));
    const digested = await repo.findById(asset.id);
    expect(digested?.sha256).toBe('b'.repeat(64));

    await repo.save(asset);
    const cleared = await repo.findById(asset.id);
    expect(cleared?.sha256).toBeNull();
  });

  it('stores a reader-computed digest without touching the rest, and ignores a missing asset', async () => {
    const project = await setupProject();
    const { fileNodeId } = await setupFileNode(project.id.value);
    const asset = createTestAsset(fileNodeId);
    await repo.save(asset);
    const read = await repo.findById(asset.id);
    if (read === null) throw new Error('expected the asset');
    expect(await repo.recordSha256(read, 'd'.repeat(64))).toBe(true);
    const found = await repo.findById(asset.id);
    expect(found?.sha256).toBe('d'.repeat(64));
    expect(found?.mimeType.value).toBe(asset.mimeType.value);

    const missing = new Asset(FileNodeId.create('00000000-0000-4000-8000-000000000002'), MimeType.create('image/png'), 1n);
    expect(await repo.recordSha256(missing, 'd'.repeat(64))).toBe(false);
  });

  it('replaces what an existing asset is, clearing a digest the writer did not compute, and creates a missing one', async () => {
    const project = await setupProject();
    const { fileNodeId } = await setupFileNode(project.id.value);
    await repo.save(createTestAsset(fileNodeId));
    const read = await repo.findById(fileNodeId);
    if (read === null) throw new Error('expected the asset');
    expect(await repo.recordSha256(read, 'd'.repeat(64))).toBe(true);

    await repo.replace(new Asset(fileNodeId, MimeType.create('image/webp'), 7n));
    const replaced = await repo.findById(fileNodeId);
    expect(replaced?.mimeType.value).toBe('image/webp');
    expect(replaced?.sizeBytes).toBe(7n);
    expect(replaced?.sha256).toBeNull();

    const { fileNodeId: missing } = await setupFileNode(project.id.value, 'other.png');
    await repo.replace(new Asset(missing, MimeType.create('image/png'), 3n, undefined, null, 'e'.repeat(64)));
    const stored1 = await repo.findById(missing);
    expect(stored1?.sha256).toBe('e'.repeat(64));
  });

  it('should return null when finding by non-existent id', async () => {
    const result = await repo.findById(FileNodeId.create('00000000-0000-4000-8000-000000000001'));
    expect(result).toBeNull();
  });

  it('finds several assets at once, ignoring ids that have none', async () => {
    const project = await setupProject();
    const { fileNodeId: firstId } = await setupFileNode(project.id.value, 'first.png');
    const { fileNodeId: secondId } = await setupFileNode(project.id.value, 'second.png');
    const { fileNodeId: withoutAsset } = await setupFileNode(project.id.value, 'third.png');
    await repo.save(createTestAsset(firstId));
    await repo.save(createTestAsset(secondId));

    const found = await repo.findByIds([firstId, secondId, withoutAsset]);

    expect(found.map((asset) => asset.id.value).toSorted()).toEqual(
      [firstId.value, secondId.value].toSorted(),
    );
  });

  it('asks the database nothing when there are no ids to look up', async () => {
    const findMany = jest.spyOn(client.asset, 'findMany');

    const found = await repo.findByIds([]);

    expect(found).toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
    findMany.mockRestore();
  });

  it('should delete an asset', async () => {
    const project = await setupProject();
    const { fileNodeId } = await setupFileNode(project.id.value);
    const asset = createTestAsset(fileNodeId);
    await repo.save(asset);
    await repo.delete(asset.id);
    const found = await repo.findById(asset.id);
    expect(found).toBeNull();
  });

  describeAssetRepositoryContract<Asset>(async () => {
    const project = await setupProject();
    return {
      async file() {
        const { fileNodeId } = await setupFileNode(project.id.value, `${randomUUID()}.png`);
        return fileNodeId.value;
      },
      write: (fileId, sizeBytes, writtenAt) => repo.replace(new Asset(FileNodeId.create(fileId), MimeType.create('image/png'), sizeBytes, writtenAt)),
      async read(fileId) {
        const asset = await repo.findById(FileNodeId.create(fileId));
        return asset === null ? null : { read: asset, snapshot: { sizeBytes: asset.sizeBytes, sha256: asset.sha256 } };
      },
      record: (read, sha256) => repo.recordSha256(read, sha256),
      remove: (fileId) => repo.delete(FileNodeId.create(fileId)),
      swap: (fileId, sizeBytes, expectedSha256, sha256, write) =>
        repo.replaceIfSha256(new Asset(FileNodeId.create(fileId), MimeType.create('image/png'), sizeBytes, undefined, null, sha256), expectedSha256, write),
    };
  });

  async function setupProject(): Promise<Project> {
    const owner = createTestUser();
    await userRepo.save(owner);
    const project = createTestProject();
    await projectRepo.save(project);
    return project;
  }

  async function setupFileNode(projectId: string, name = 'test.png'): Promise<{ fileNodeId: FileNodeId }> {
    const folderId = randomUUID();
    await client.fileNode.create({ data: { id: folderId, projectId, name: `root-${folderId}`, type: 'FOLDER', path: `/${folderId}`, parentId: null } });
    const fileId = randomUUID();
    await client.fileNode.create({ data: { id: fileId, projectId, name, type: 'FILE', path: `/${folderId}/${name}`, parentId: folderId } });
    return { fileNodeId: FileNodeId.create(fileId) };
  }
});
