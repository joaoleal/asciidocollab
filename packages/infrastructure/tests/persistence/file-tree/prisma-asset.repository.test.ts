import { randomUUID } from 'crypto';
import { Asset, AssetRepository, FileNode, FilePath, MimeType, UserRepository, ProjectRepository, Project, FileNodeId } from '@asciidocollab/domain';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PrismaAssetRepository } from '../../../src/persistence/file-tree/prisma-asset.repository';
import { PrismaFileNodeRepository } from '../../../src/persistence/file-tree/prisma-file-node.repository';
import { FilesystemProjectFileStore } from '../../../src/persistence/storage/filesystem-project-file-store';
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

  /** The test database's address, for a client with a pool of its own. */
  function databaseUrl(): string {
    return `postgresql://test:test@${container.container.getHost()}:${container.container.getMappedPort(5432)}/test`;
  }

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

  /** Reads the digest stored for the asset. */
  async function digestOf(fileNodeId: FileNodeId): Promise<string | null | undefined> {
    const asset = await repo.findById(fileNodeId);
    return asset?.sha256;
  }

  describe('replacing an asset whose record cannot be stored after its bytes were written', () => {
    const OLD_DIGEST = 'a'.repeat(64);
    const NEW_DIGEST = 'b'.repeat(64);
    const PATH = FilePath.create('/images/picture.png');
    let storageRoot: string;
    let store: FilesystemProjectFileStore;

    beforeEach(async () => {
      storageRoot = await mkdtemp(path.join(tmpdir(), 'asset-replace-'));
      store = new FilesystemProjectFileStore(storageRoot);
    });

    afterEach(async () => {
      await rm(storageRoot, { recursive: true, force: true });
    });

    /** Makes an asset whose stored digest is the old one, with the old bytes on disk. */
    async function oldAsset(): Promise<{ project: Project; fileNodeId: FileNodeId }> {
      const project = await setupProject();
      const { fileNodeId } = await setupFileNode(project.id.value);
      await repo.save(new Asset(fileNodeId, MimeType.create('image/png'), 3n, undefined, null, OLD_DIGEST));
      await store.write(project.id, PATH, Buffer.from('old'));
      return { project, fileNodeId };
    }

    /** Reads the file's bytes as text. */
    async function bytesOf(project: Project): Promise<string | undefined> {
      const bytes = await store.read(project.id, PATH);
      return bytes?.toString();
    }

    /** Lists what the project's folder holds besides the file itself: a staged or kept copy left behind. */
    async function leftovers(project: Project): Promise<string[]> {
      const names = await readdir(path.join(storageRoot, project.id.value, 'images'));
      return names.filter((name) => name !== 'picture.png');
    }

    it('keeps the old bytes and the old digest when the commit fails after the bytes were placed', async () => {
      const { project, fileNodeId } = await oldAsset();
      const replacement = new Asset(fileNodeId, MimeType.create('image/png'), 3n, undefined, null, NEW_DIGEST);
      let placedBytes: string | undefined;
      // The replacement runs on a pool of its own, whose connection this test kills: when the kill reaches a
      // COMMIT already sent, the Prisma pg adapter hands the dead connection back to its pool, where the next
      // query would fail on it. Killed by name, so no other connection is touched.
      const doomedName = `asset-replace-${randomUUID()}`;
      const doomed = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl(), application_name: doomedName }) });

      try {
        await expect(
          new PrismaAssetRepository(doomed).replaceIfSha256(replacement, OLD_DIGEST, async () => {
            const staged = await store.stage(project.id, PATH, Buffer.from('new'));
            return {
              discard: () => staged.discard(),
              async place() {
                const placed = await staged.place();
                placedBytes = await bytesOf(project);
                // Ends the replacement's own connection, so its transaction can no longer commit.
                await client.$queryRaw`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = ${doomedName} AND state = 'idle in transaction'`;
                return placed;
              },
            };
          }),
        ).rejects.toThrow();
      } finally {
        await doomed.$disconnect();
      }

      expect(placedBytes).toBe('new');
      expect(await digestOf(fileNodeId)).toBe(OLD_DIGEST);
      expect(await bytesOf(project)).toBe('old');
      expect(await leftovers(project)).toEqual([]);
    });

    it('places nothing when staging ran past the time the row may still be held', async () => {
      const { project, fileNodeId } = await oldAsset();
      const shortHold = new PrismaAssetRepository(client, { timeoutMs: 1500, placeMarginMs: 1000 });
      const replacement = new Asset(fileNodeId, MimeType.create('image/png'), 3n, undefined, null, NEW_DIGEST);

      await expect(
        shortHold.replaceIfSha256(replacement, OLD_DIGEST, async () => {
          const staged = await store.stage(project.id, PATH, Buffer.from('new'));
          await new Promise((resolve) => setTimeout(resolve, 700));
          return staged;
        }),
      ).rejects.toThrow('nothing was replaced');

      expect(await digestOf(fileNodeId)).toBe(OLD_DIGEST);
      expect(await bytesOf(project)).toBe('old');
      expect(await leftovers(project)).toEqual([]);
    });

    it('places nothing when the database ended the hold while the bytes were still being staged', async () => {
      const { project, fileNodeId } = await oldAsset();
      const shortHold = new PrismaAssetRepository(client, { timeoutMs: 500, placeMarginMs: 100 });
      const replacement = new Asset(fileNodeId, MimeType.create('image/png'), 3n, undefined, null, NEW_DIGEST);

      await expect(
        shortHold.replaceIfSha256(replacement, OLD_DIGEST, async () => {
          const staged = await store.stage(project.id, PATH, Buffer.from('new'));
          await new Promise((resolve) => setTimeout(resolve, 1000));
          return staged;
        }),
      ).rejects.toThrow();

      expect(await digestOf(fileNodeId)).toBe(OLD_DIGEST);
      expect(await bytesOf(project)).toBe('old');
      expect(await leftovers(project)).toEqual([]);
    });

    it('stages at the path the file has by then, and keeps a rename waiting until the bytes are in place', async () => {
      const { project, fileNodeId } = await oldAsset();
      const nodes = new PrismaFileNodeRepository(client);
      const node = await nodes.findById(fileNodeId);
      if (node === null) throw new Error('expected the file');
      const replacement = new Asset(fileNodeId, MimeType.create('image/png'), 3n, undefined, null, NEW_DIGEST);
      const events: string[] = [];
      let renaming: Promise<unknown> = Promise.resolve();

      await repo.replaceIfSha256(replacement, OLD_DIGEST, async (path) => {
        events.push(path.value);
        const renamed = new FileNode(node.id, node.projectId, node.parentId, 'new.png', node.type, FilePath.create('/new.png'));
        renaming = nodes.relocate(renamed, node.path, async () => { events.push('files move'); return { success: true, value: undefined }; });
        await new Promise((resolve) => setTimeout(resolve, 300));
        const staged = await store.stage(project.id, PATH, Buffer.from('new'));
        return { ...staged, place: async () => { events.push('placed'); return staged.place(); } };
      });
      await renaming;

      expect(events).toEqual([node.path.value, 'placed', 'files move']);
    });

    it('leaves the connections free while many replacements wait for a rename', async () => {
      const { project, fileNodeId } = await oldAsset();
      const nodes = new PrismaFileNodeRepository(client);
      const node = await nodes.findById(fileNodeId);
      if (node === null) throw new Error('expected the file');
      const replacement = new Asset(fileNodeId, MimeType.create('image/png'), 3n, undefined, null, NEW_DIGEST);
      const moving = Promise.withResolvers<void>();
      const move = Promise.withResolvers<void>();
      const renamed = new FileNode(node.id, node.projectId, node.parentId, 'new.png', node.type, FilePath.create('/new.png'));
      const renaming = nodes.relocate(renamed, node.path, async () => {
        moving.resolve();
        await move.promise;
        return { success: true, value: undefined };
      });
      await moving.promise;
      const stage = jest.fn(() => store.stage(project.id, PATH, Buffer.from('new')));

      // More of them than the client has connections.
      const replacing = Array.from({ length: 30 }, () => repo.replaceIfSha256(replacement, OLD_DIGEST, stage));
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(await nodes.findById(node.id)).not.toBeNull();
      expect(stage).not.toHaveBeenCalled();
      move.resolve();
      await renaming;

      const replaced = await Promise.all(replacing);
      expect(replaced.filter(Boolean)).toHaveLength(1);
      expect(stage).toHaveBeenCalledTimes(1);
      expect(await bytesOf(project)).toBe('new');
    });

    it('drops the kept old bytes once the replacement committed', async () => {
      const { project, fileNodeId } = await oldAsset();
      const replacement = new Asset(fileNodeId, MimeType.create('image/png'), 3n, undefined, null, NEW_DIGEST);

      expect(await repo.replaceIfSha256(replacement, OLD_DIGEST, () => store.stage(project.id, PATH, Buffer.from('new')))).toBe(true);

      expect(await digestOf(fileNodeId)).toBe(NEW_DIGEST);
      expect(await bytesOf(project)).toBe('new');
      expect(await leftovers(project)).toEqual([]);
    });

    it('keeps the new bytes and the new digest when dropping the old bytes fails after the commit', async () => {
      const { project, fileNodeId } = await oldAsset();
      const replacement = new Asset(fileNodeId, MimeType.create('image/png'), 3n, undefined, null, NEW_DIGEST);

      const replaced = await repo.replaceIfSha256(replacement, OLD_DIGEST, async () => {
        const staged = await store.stage(project.id, PATH, Buffer.from('new'));
        return {
          discard: () => staged.discard(),
          async place() {
            const placed = await staged.place();
            return {
              undo: () => placed.undo(),
              keep: () => Promise.reject(new Error('the backup could not be removed')),
            };
          },
        };
      });

      expect(replaced).toBe(true);
      expect(await digestOf(fileNodeId)).toBe(NEW_DIGEST);
      expect(await bytesOf(project)).toBe('new');
    });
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
      swap: (fileId, sizeBytes, expectedSha256, sha256, stage) =>
        repo.replaceIfSha256(new Asset(FileNodeId.create(fileId), MimeType.create('image/png'), sizeBytes, undefined, null, sha256), expectedSha256, stage),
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
