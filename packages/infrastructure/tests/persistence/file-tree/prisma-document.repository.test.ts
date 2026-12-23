import { DocumentRepository, UserRepository, ProjectRepository, FileNodeRepository, DocumentId, FilePath, FileNode, FileNodeType, YjsStateId, FileNodeId } from '@asciidocollab/domain';
import { PrismaClient } from '@prisma/client';
import { PrismaDocumentRepository } from '../../../src/persistence/file-tree/prisma-document.repository';
import { PrismaUserRepository } from '../../../src/persistence/user/prisma-user.repository';
import { PrismaProjectRepository } from '../../../src/persistence/project/prisma-project.repository';
import { PrismaFileNodeRepository } from '../../../src/persistence/file-tree/prisma-file-node.repository';
import { startTestContainer, stopTestContainer, TestContainer } from '../../helpers/prisma-test-container';
import { createTestUser, createTestProject, createTestFileNode, createTestDocument } from '../../helpers/test-data';
import { ContentId, Document } from '@asciidocollab/domain';
import { describeDocumentRepositoryContract } from '../../../../domain/tests/ports/file-tree/document-repository.contract';

describe('PrismaDocumentRepository', () => {
  let container: TestContainer;
  let client: PrismaClient;
  let repo: DocumentRepository;
  let userRepo: UserRepository;
  let projectRepo: ProjectRepository;
  let fileNodeRepo: FileNodeRepository;

  beforeAll(async () => {
    container = await startTestContainer();
    client = container.client;
    repo = new PrismaDocumentRepository(client);
    userRepo = new PrismaUserRepository(client);
    projectRepo = new PrismaProjectRepository(client);
    fileNodeRepo = new PrismaFileNodeRepository(client);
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

  it('should save and find a document by id', async () => {
    const fileNode = await setupFileNode();
    const document = createTestDocument(fileNode.id);
    await repo.save(document);

    const found = await repo.findById(document.id);
    expect(found).not.toBeNull();
    expect(found!.id.value).toBe(document.id.value);
  });

  it('should return null when finding by non-existent id', async () => {
    const result = await repo.findById(DocumentId.create('00000000-0000-4000-8000-000000000001'));
    expect(result).toBeNull();
  });

  it('should find a document by file node id', async () => {
    const fileNode = await setupFileNode();
    const document = createTestDocument(fileNode.id);
    await repo.save(document);

    const found = await repo.findByFileNodeId(fileNode.id);
    expect(found).not.toBeNull();
    expect(found!.id.value).toBe(document.id.value);
  });

  it('should find documents by multiple file node ids', async () => {
    const function1 = await setupFileNode('doc1.adoc');
    const function2 = await setupFileNode('doc2.adoc');
    const document1 = createTestDocument(function1.id);
    const document2 = createTestDocument(function2.id);
    await repo.save(document1);
    await repo.save(document2);

    const found = await repo.findByFileNodeIds([function1.id, function2.id]);
    expect(found).toHaveLength(2);
  });

  it('should delete a document', async () => {
    const fileNode = await setupFileNode();
    const document = createTestDocument(fileNode.id);
    await repo.save(document);
    await repo.delete(document.id);
    const found = await repo.findById(document.id);
    expect(found).toBeNull();
  });

  it('deletes exactly the named documents at once', async () => {
    const goneNode = await setupFileNode('gone.adoc');
    const keptNode = await setupFileNode('kept.adoc');
    const document = createTestDocument(goneNode.id);
    const other = createTestDocument(keptNode.id);
    await repo.save(document);
    await repo.save(other);

    await repo.deleteMany([document.id]);

    expect(await repo.findById(document.id)).toBeNull();
    expect(await repo.findById(other.id)).not.toBeNull();
  });

  it('should find a document by yjsStateId', async () => {
    const fileNode = await setupFileNode();
    const document = createTestDocument(fileNode.id);
    await repo.save(document);

    const found = await repo.findByYjsStateId(document.yjsStateId);
    expect(found).not.toBeNull();
    expect(found!.id.value).toBe(document.id.value);
  });

  it('should return null when finding by non-existent yjsStateId', async () => {
    const result = await repo.findByYjsStateId(YjsStateId.create('00000000-0000-4000-8000-000000000002'));
    expect(result).toBeNull();
  });

  it('should return null when finding by non-existent fileNodeId', async () => {
    const result = await repo.findByFileNodeId(FileNodeId.create('00000000-0000-4000-8000-000000000003'));
    expect(result).toBeNull();
  });

  describeDocumentRepositoryContract(async () => {
    const made = new Map<string, Document>();
    return {
      async document(contentId) {
        const fileNode = await setupFileNode(`${made.size}.adoc`);
        const document = createTestDocument(fileNode.id, { contentId: ContentId.create(contentId) });
        made.set(document.id.value, document);
        await repo.save(document);
        return document.id.value;
      },
      async contentIdOf(documentId) {
        const document = await repo.findById(DocumentId.create(documentId));
        return document?.contentId.value ?? null;
      },
      remove: (documentId) => repo.delete(DocumentId.create(documentId)),
      swap(documentId, expectedContentId, contentId, stage) {
        const found = made.get(documentId);
        if (found === undefined) throw new Error('expected a document made by the driver');
        const document = new Document(found.id, found.fileNodeId, ContentId.create(contentId), found.yjsStateId, found.mimeType);
        return repo.replaceIfContentId(document, ContentId.create(expectedContentId), stage);
      },
    };
  });

  async function setupFileNode(name = 'test.adoc'): Promise<FileNode> {
    const owner = createTestUser();
    await userRepo.save(owner);
    const project = createTestProject();
    await projectRepo.save(project);
    const folder = createTestFileNode(project.id, { type: FileNodeType.create('folder'), path: FilePath.create('/docs') });
    await fileNodeRepo.save(folder);
    const node = createTestFileNode(project.id, { parentId: folder.id, name, path: FilePath.create(`/docs/${name}`) });
    await fileNodeRepo.save(node);
    return node;
  }
});
