import { FileNodeRepository, UserRepository, ProjectRepository, FileNodeType, FilePath, Project } from '@asciidocollab/domain';
import { PrismaClient } from '@prisma/client';
import { PrismaFileNodeRepository } from '../../../src/persistence/file-tree/prisma-file-node.repository';
import { PrismaUserRepository } from '../../../src/persistence/user/prisma-user.repository';
import { PrismaProjectRepository } from '../../../src/persistence/project/prisma-project.repository';
import { startTestContainer, stopTestContainer, TestContainer } from '../../helpers/prisma-test-container';
import { createTestUser, createTestProject, createTestFileNode } from '../../helpers/test-data';
import { FileNode, FileNodeId, Timestamps } from '@asciidocollab/domain';

describe('PrismaFileNodeRepository', () => {
  let container: TestContainer;
  let client: PrismaClient;
  let repo: FileNodeRepository;
  let userRepo: UserRepository;
  let projectRepo: ProjectRepository;

  beforeAll(async () => {
    container = await startTestContainer();
    client = container.client;
    repo = new PrismaFileNodeRepository(client);
    userRepo = new PrismaUserRepository(client);
    projectRepo = new PrismaProjectRepository(client);
  });

  afterAll(async () => {
    await stopTestContainer(container);
  });

  beforeEach(async () => {
    await client.document.deleteMany();
    await client.fileNode.deleteMany();
    await client.project.deleteMany();
    await client.user.deleteMany();
  });

  it('should save and find a file node by id', async () => {
    const { project } = await setupProject();
    const node = createTestFileNode(project.id, { type: FileNodeType.create('folder'), path: createPath('/root') });
    await repo.save(node);

    const found = await repo.findById(node.id);
    expect(found).not.toBeNull();
    expect(found!.id.value).toBe(node.id.value);
  });

  it('should return null when finding by non-existent id', async () => {
    const result = await repo.findById(FileNodeId.create('00000000-0000-4000-8000-000000000001'));
    expect(result).toBeNull();
  });

  it('should find nodes by parent id', async () => {
    const { project } = await setupProject();
    const folder = createTestFileNode(project.id, { name: 'folder', type: FileNodeType.create('folder'), path: createPath('/folder') });
    await repo.save(folder);

    const child = createTestFileNode(project.id, { parentId: folder.id, name: 'child.adoc', path: createPath('/folder/child.adoc') });
    await repo.save(child);

    const children = await repo.findByParentId(folder.id);
    expect(children).toHaveLength(1);
    expect(children[0].id.value).toBe(child.id.value);
  });

  it('should find nodes by project id', async () => {
    const { project } = await setupProject();
    const node1 = createTestFileNode(project.id, { type: FileNodeType.create('folder'), path: createPath('/folder1') });
    const node2 = createTestFileNode(project.id, { type: FileNodeType.create('folder'), path: createPath('/folder2') });
    await repo.save(node1);
    await repo.save(node2);

    const nodes = await repo.findByProjectId(project.id);
    expect(nodes).toHaveLength(2);
  });

  it('should move a node to a new parent', async () => {
    const { project } = await setupProject();
    const folder1 = createTestFileNode(project.id, { name: 'folder1', type: FileNodeType.create('folder'), path: createPath('/folder1') });
    const folder2 = createTestFileNode(project.id, { name: 'folder2', type: FileNodeType.create('folder'), path: createPath('/folder2') });
    await repo.save(folder1);
    await repo.save(folder2);

    const child = createTestFileNode(project.id, { parentId: folder1.id, name: 'doc.adoc', path: createPath('/folder1/doc.adoc') });
    await repo.save(child);

    await repo.move(child.id, folder2.id);
    const found = await repo.findById(child.id);
    expect(found).not.toBeNull();
    expect(found!.parentId!.value).toBe(folder2.id.value);
  });

  it('gives everything below a relocated folder its new path, and nothing beside it', async () => {
    const { project } = await setupProject();
    const target = createTestFileNode(project.id, { name: 'to', type: FileNodeType.create('folder'), path: createPath('/to') });
    // `_` and `%` would match other names in a LIKE pattern.
    const folder = createTestFileNode(project.id, { name: 'a_%', type: FileNodeType.create('folder'), path: createPath('/a_%') });
    const inner = createTestFileNode(project.id, { parentId: folder.id, name: 'in', type: FileNodeType.create('folder'), path: createPath('/a_%/in') });
    const file = createTestFileNode(project.id, { parentId: inner.id, name: '\u{1F600}.adoc', path: createPath('/a_%/in/\u{1F600}.adoc') });
    const beside = createTestFileNode(project.id, { parentId: target.id, name: 'a_%.adoc', path: createPath('/a_%.adoc') });
    const alike = createTestFileNode(project.id, { parentId: target.id, name: 'c.adoc', path: createPath('/abc/c.adoc') });
    for (const node of [target, folder, inner, file, beside, alike]) await repo.save(node);
    const other = await setupProject();
    const elsewhere = createTestFileNode(other.project.id, { parentId: target.id, name: 'x.adoc', path: createPath('/a_%/x.adoc') });
    await repo.save(elsewhere);

    const now = new Date();
    await repo.relocate(new FileNode(folder.id, project.id, target.id, '\u{1F680}b', folder.type, createPath('/to/\u{1F680}b'), new Timestamps(folder.createdAt, now)), folder.path);

    expect(await repo.findById(folder.id)).toMatchObject({ name: '\u{1F680}b', parentId: target.id });
    const stored = await Promise.all([folder, inner, file, beside, alike, elsewhere].map(({ id }) => repo.findById(id)));
    expect(stored.map((node) => node?.path.value)).toEqual([
      '/to/\u{1F680}b', '/to/\u{1F680}b/in', '/to/\u{1F680}b/in/\u{1F600}.adoc', '/a_%.adoc', '/abc/c.adoc', '/a_%/x.adoc',
    ]);
    expect(stored[2]?.updatedAt).toEqual(now);
  });

  it('relocates a file in a transaction too, which a dropped connection can not leave to finish later', async () => {
    const { project } = await setupProject();
    const folder = createTestFileNode(project.id, { name: 'a', type: FileNodeType.create('folder'), path: createPath('/a') });
    const file = createTestFileNode(project.id, { parentId: folder.id, name: 'x.adoc', path: createPath('/a/x.adoc') });
    for (const node of [folder, file]) await repo.save(node);
    const transaction = jest.spyOn(client, '$transaction');

    await repo.relocate(new FileNode(file.id, project.id, folder.id, 'y.adoc', file.type, createPath('/a/y.adoc')), file.path);

    expect(transaction).toHaveBeenCalledTimes(1);
    transaction.mockRestore();
    const stored = await repo.findById(file.id);
    expect(stored?.path.value).toBe('/a/y.adoc');
  });

  it('relocates nothing when one of the new paths is taken', async () => {
    const { project } = await setupProject();
    const folder = createTestFileNode(project.id, { name: 'a', type: FileNodeType.create('folder'), path: createPath('/a') });
    const file = createTestFileNode(project.id, { parentId: folder.id, name: 'x.adoc', path: createPath('/a/x.adoc') });
    const taken = createTestFileNode(project.id, { parentId: folder.id, name: 'x.adoc', path: createPath('/b/x.adoc') });
    for (const node of [folder, file, taken]) await repo.save(node);

    await expect(repo.relocate(new FileNode(folder.id, project.id, null, 'b', folder.type, createPath('/b')), folder.path)).rejects.toThrow();

    const stored = await Promise.all([folder, file].map(({ id }) => repo.findById(id)));
    expect(stored.map((node) => node?.path.value)).toEqual(['/a', '/a/x.adoc']);
  });

  it('should delete a file node', async () => {
    const { project } = await setupProject();
    const folder = createTestFileNode(project.id, { type: FileNodeType.create('folder'), name: 'todelete', path: createPath('/todelete') });
    await repo.save(folder);
    await repo.delete(folder.id);
    const found = await repo.findById(folder.id);
    expect(found).toBeNull();
  });

  it('deletes exactly the named nodes at once, parents and children alike', async () => {
    const { project } = await setupProject();
    const folder = createTestFileNode(project.id, { type: FileNodeType.create('folder'), name: 'gone', path: createPath('/gone') });
    const child = createTestFileNode(project.id, { parentId: folder.id, name: 'a.adoc', path: createPath('/gone/a.adoc') });
    const other = createTestFileNode(project.id, { type: FileNodeType.create('folder'), name: 'kept', path: createPath('/kept') });
    for (const node of [folder, child, other]) await repo.save(node);

    await repo.deleteMany([child.id, folder.id, FileNodeId.create('00000000-0000-4000-8000-000000000002')]);
    await repo.deleteMany([]);

    const left = await repo.findByProjectId(project.id);
    expect(left.map((node) => node.id.value)).toEqual([other.id.value]);
  });

  it('should handle delete of non-existent node', async () => {
    const id = FileNodeId.create('00000000-0000-4000-8000-000000000002');
    await expect(repo.delete(id)).resolves.not.toThrow();
  });

  async function setupProject(): Promise<{ project: Project }> {
    const owner = createTestUser();
    await userRepo.save(owner);
    const project = createTestProject();
    await projectRepo.save(project);
    return { project };
  }
});

function createPath(value: string): FilePath {
  return FilePath.create(value);
}
