import { CreateFileUseCase } from '../../../src/use-cases/file-tree/create-file';
import { InMemoryProjectMemberRepository } from '../../ports/project/in-memory-project-member.repository';
import { InMemoryFileNodeRepository } from '../../ports/file-tree/in-memory-file-node.repository';
import { InMemoryDocumentRepository } from '../../ports/file-tree/in-memory-document.repository';
import { InMemoryAssetRepository } from '../../ports/file-tree/in-memory-asset.repository';
import { InMemoryProjectFileStore } from '../../ports/storage/in-memory-project-file-store';
import { InMemoryProjectRepository } from '../../ports/project/in-memory-project.repository';
import { InMemoryAuditLogRepository } from '../../ports/admin/in-memory-audit-log.repository';
import { Project } from '../../../src/entities/project';
import { ProjectMember } from '../../../src/entities/project-member';
import { FileNode } from '../../../src/entities/file-node';
import { UserId } from '../../../src/value-objects/ids/user-id';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { FileNodeId } from '../../../src/value-objects/ids/file-node-id';
import { ProjectName } from '../../../src/value-objects/project/project-name';
import { Role } from '../../../src/value-objects/identity/role';
import { FileNodeType } from '../../../src/value-objects/files/file-node-type';
import { FilePath } from '../../../src/value-objects/files/file-path';
import { MimeType } from '../../../src/value-objects/files/mime-type';
import { PermissionDeniedError } from '../../../src/errors/common/permission-denied';
import { FileNodeNotFoundError } from '../../../src/errors/file-tree/file-node-not-found';
import { FileConflictError } from '../../../src/errors/file-tree/file-conflict';
import { UnsupportedFileNameError } from '../../../src/errors/file-tree/unsupported-file-name';

describe('CreateFileUseCase', () => {
  let projectRepo: InMemoryProjectRepository;
  let projectMemberRepo: InMemoryProjectMemberRepository;
  let fileNodeRepo: InMemoryFileNodeRepository;
  let documentRepo: InMemoryDocumentRepository;
  let assetRepo: InMemoryAssetRepository;
  let fileStore: InMemoryProjectFileStore;
  let auditLogRepo: InMemoryAuditLogRepository;
  let useCase: CreateFileUseCase;

  const actorId = UserId.create('550e8400-e29b-41d4-a716-446655440001');
  const nonMemberId = UserId.create('550e8400-e29b-41d4-a716-446655440009');
  const projectId = ProjectId.create('770e8400-e29b-41d4-a716-446655440003');
  const rootFolderId = FileNodeId.create('880e8400-e29b-41d4-a716-446655440004');
  const initialContent = Buffer.from('');
  const mimeType = MimeType.create('text/asciidoc');

  beforeEach(async () => {
    projectRepo = new InMemoryProjectRepository();
    projectMemberRepo = new InMemoryProjectMemberRepository();
    fileNodeRepo = new InMemoryFileNodeRepository();
    documentRepo = new InMemoryDocumentRepository();
    assetRepo = new InMemoryAssetRepository();
    fileStore = new InMemoryProjectFileStore();
    auditLogRepo = new InMemoryAuditLogRepository();

    useCase = new CreateFileUseCase(projectMemberRepo, fileNodeRepo, documentRepo, assetRepo, fileStore, auditLogRepo);

    const project = new Project(projectId, ProjectName.create('Test'), null, [], rootFolderId);
    await projectRepo.save(project);

    const rootFolder = new FileNode(rootFolderId, projectId, null, 'Test', FileNodeType.create('folder'), FilePath.create('/'));
    await fileNodeRepo.save(rootFolder);

    const member = new ProjectMember(projectId, actorId, Role.create('editor'));
    await projectMemberRepo.addMember(member);
  });

  it('creates FileNode + Document + calls fileStore.createExclusive', async () => {
    const result = await useCase.execute(actorId, projectId, rootFolderId, 'newfile.adoc', mimeType, initialContent);
    expect(result.success).toBe(true);
    if (result.success) {
      const fileNode = await fileNodeRepo.findById(result.value.fileNodeId);
      expect(fileNode).not.toBeNull();
      const content = await fileStore.read(projectId, result.value.path);
      expect(content).not.toBeNull();
    }
  });

  it('records a file.created audit log entry on success', async () => {
    const result = await useCase.execute(actorId, projectId, rootFolderId, 'newfile.adoc', mimeType, initialContent);
    expect(result.success).toBe(true);
    const entries = await auditLogRepo.findAll();
    expect(entries).toHaveLength(1);
    expect(entries[0].action).toBe('file.created');
    expect(entries[0].metadata.path).toBe('/newfile.adoc');
  });

  it('returns FileConflictError when path is taken', async () => {
    await useCase.execute(actorId, projectId, rootFolderId, 'newfile.adoc', mimeType, initialContent);
    const result = await useCase.execute(actorId, projectId, rootFolderId, 'newfile.adoc', mimeType, initialContent);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(FileConflictError);
    }
  });

  it('returns PermissionDeniedError for non-member', async () => {
    const result = await useCase.execute(nonMemberId, projectId, rootFolderId, 'test.adoc', mimeType, initialContent);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(PermissionDeniedError);
    }
  });

  it('records an authz.denied audit log entry for a non-member', async () => {
    const result = await useCase.execute(nonMemberId, projectId, rootFolderId, 'test.adoc', mimeType, initialContent);
    expect(result.success).toBe(false);
    const entries = await auditLogRepo.findAll();
    expect(entries).toHaveLength(1);
    expect(entries[0].action).toBe('authz.denied');
    expect(entries[0].resourceType).toBe('Project');
    expect(entries[0].resourceId).toBe(projectId.value);
    expect(entries[0].metadata.reason).toBe('not_a_project_member');
  });

  it('denies a viewer and records insufficient_role', async () => {
    const viewerId = UserId.create('550e8400-e29b-41d4-a716-44665544000a');
    await projectMemberRepo.addMember(new ProjectMember(projectId, viewerId, Role.create('viewer')));
    const result = await useCase.execute(viewerId, projectId, rootFolderId, 'test.adoc', mimeType, initialContent);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.name).toBe('PermissionDeniedError');
    const entries = await auditLogRepo.findAll();
    expect(entries[0].metadata.reason).toBe('insufficient_role');
  });

  it('returns FileNodeNotFoundError for unknown parent', async () => {
    const unknownId = FileNodeId.create('ff0e8400-e29b-41d4-a716-446655440099');
    const result = await useCase.execute(actorId, projectId, unknownId, 'test.adoc', mimeType, initialContent);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(FileNodeNotFoundError);
    }
  });

  it('answers UnsupportedFileNameError for a name with path traversal (..), creating nothing', async () => {
    const existing = await fileNodeRepo.findByProjectId(projectId);
    const result = await useCase.execute(actorId, projectId, rootFolderId, '../secret.adoc', mimeType, initialContent);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(UnsupportedFileNameError);
    expect(await fileNodeRepo.findByProjectId(projectId)).toHaveLength(existing.length);
  });

  it('answers UnsupportedFileNameError for a name containing a newline, creating nothing', async () => {
    const existing = await fileNodeRepo.findByProjectId(projectId);
    const result = await useCase.execute(actorId, projectId, rootFolderId, 'bad\nname.adoc', mimeType, initialContent);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(UnsupportedFileNameError);
    expect(await fileNodeRepo.findByProjectId(projectId)).toHaveLength(existing.length);
  });

  it('answers UnsupportedFileNameError for a name with a forward slash, creating nothing', async () => {
    const existing = await fileNodeRepo.findByProjectId(projectId);
    const result = await useCase.execute(actorId, projectId, rootFolderId, 'a/b.adoc', mimeType, initialContent);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(UnsupportedFileNameError);
    expect(await fileNodeRepo.findByProjectId(projectId)).toHaveLength(existing.length);
  });

  it('answers UnsupportedFileNameError for an empty name, creating nothing', async () => {
    const existing = await fileNodeRepo.findByProjectId(projectId);
    const result = await useCase.execute(actorId, projectId, rootFolderId, '', mimeType, initialContent);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(UnsupportedFileNameError);
    expect(await fileNodeRepo.findByProjectId(projectId)).toHaveLength(existing.length);
  });

  it.each(['Übersicht.adoc', 'logo@2x.png', 'notes (1).adoc', '50%.adoc', 'a#b.adoc', 'a?b.adoc'])(
    'creates a file named %s, as a repository may also bring in',
    async (name) => {
      const result = await useCase.execute(actorId, projectId, rootFolderId, name, mimeType, initialContent);
      expect(result.success).toBe(true);
      if (result.success) expect(result.value.path.value).toBe(`/${name}`);
    },
  );

  it.each(['.gitignore', 'README.md', 'notes.txt', 'package.json'])('makes a new %s an editable document', async (name) => {
    const result = await useCase.execute(actorId, projectId, rootFolderId, name, mimeType, initialContent);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(await documentRepo.findByFileNodeId(result.value.fileNodeId)).not.toBeNull();
    expect(await assetRepo.findById(result.value.fileNodeId)).toBeNull();
  });

  it.each(['logo.png', 'diagram.svg', 'manual.pdf'])('makes a new %s an asset, as a picture or a PDF is wherever it comes from', async (name) => {
    const result = await useCase.execute(actorId, projectId, rootFolderId, name, mimeType, initialContent);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(await documentRepo.findByFileNodeId(result.value.fileNodeId)).toBeNull();
    const asset = await assetRepo.findById(result.value.fileNodeId);
    expect(asset?.mimeType.value).toBe('application/octet-stream');
    // Nobody computed the digest of the bytes written, so the next read does.
    expect(asset?.sha256).toBeNull();
  });

  it('answers UnsupportedFileNameError for a name with a text-direction override, creating nothing', async () => {
    const result = await useCase.execute(actorId, projectId, rootFolderId, 'cod\u202Eexe.adoc', mimeType, initialContent);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(UnsupportedFileNameError);
      expect(result.error.message).toBe(
        'This name cannot be used: a name cannot hold characters that reverse text direction or replace unreadable ones.',
      );
    }
  });

  it('creates a file with spaces in the name', async () => {
    const result = await useCase.execute(actorId, projectId, rootFolderId, 'my document.adoc', mimeType, initialContent);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.value.path.value).toBe('/my document.adoc');
      const fileNode = await fileNodeRepo.findById(result.value.fileNodeId);
      expect(fileNode?.name).toBe('my document.adoc');
    }
  });

  test('reports why the file could not be recorded also when its bytes can not be removed', async () => {
    const logger = { warn: jest.fn() };
    fileNodeRepo.save = async () => { throw new Error('the database is away'); };
    fileStore.remove = async () => { throw new Error('read-only file system'); };
    const creating = new CreateFileUseCase(projectMemberRepo, fileNodeRepo, documentRepo, assetRepo, fileStore, auditLogRepo, logger);

    await expect(creating.execute(actorId, projectId, rootFolderId, 'newfile.adoc', mimeType, initialContent)).rejects.toThrow('the database is away');

    expect(logger.warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ path: '/newfile.adoc', error: 'read-only file system' }));
  });

  test('a failed audit write does NOT fail the operation and is logged', async () => {
    const throwingAudit = { save: jest.fn().mockRejectedValue(new Error('audit db down')) } as never;
    const logger = { warn: jest.fn() };
    jest.spyOn(fileStore, 'remove');

    const resilientUseCase = new CreateFileUseCase(projectMemberRepo, fileNodeRepo, documentRepo, assetRepo, fileStore, throwingAudit, logger);

    const result = await resilientUseCase.execute(actorId, projectId, rootFolderId, 'newfile.adoc', mimeType, initialContent);
    expect(result.success).toBe(true);
    expect(logger.warn).toHaveBeenCalled();
    // The already-committed content must NOT be torn down by the compensation path.
    expect(fileStore.remove).not.toHaveBeenCalled();
  });
});

describe('CreateFileUseCase — orphan cleanup on DB failure', () => {
  let projectMemberRepo2: InMemoryProjectMemberRepository;
  let fileNodeRepo2: InMemoryFileNodeRepository;
  let documentRepo2: InMemoryDocumentRepository;
  let fileStore2: InMemoryProjectFileStore;

  const actorId2 = UserId.create('550e8400-e29b-41d4-a716-330000000001');
  const projectId2 = ProjectId.create('770e8400-e29b-41d4-a716-330000000003');
  const rootFolderId2 = FileNodeId.create('880e8400-e29b-41d4-a716-330000000004');

  beforeEach(async () => {
    projectMemberRepo2 = new InMemoryProjectMemberRepository();
    fileNodeRepo2 = new InMemoryFileNodeRepository();
    documentRepo2 = new InMemoryDocumentRepository();
    fileStore2 = new InMemoryProjectFileStore();

    const rootFolder2 = new FileNode(
      rootFolderId2, projectId2, null, 'root',
      FileNodeType.create('folder'), FilePath.create('/'),
    );
    await fileNodeRepo2.save(rootFolder2);
    await projectMemberRepo2.addMember(new ProjectMember(projectId2, actorId2, Role.create('editor')));
  });

  it('cleans up the disk file when fileNodeRepo.save throws after createExclusive succeeds', async () => {
    fileNodeRepo2.save = jest.fn().mockRejectedValue(new Error('DB down'));

    const useCase2 = new CreateFileUseCase(projectMemberRepo2, fileNodeRepo2, documentRepo2, new InMemoryAssetRepository(), fileStore2, new InMemoryAuditLogRepository());

    await expect(
      useCase2.execute(actorId2, projectId2, rootFolderId2, 'new.adoc', MimeType.create('text/asciidoc'), Buffer.from(''))
    ).rejects.toThrow('DB down');

    // The file must have been cleaned up — no orphan on disk
    const orphan = await fileStore2.read(projectId2, FilePath.create('/new.adoc'));
    expect(orphan).toBeNull();
  });

  describe('in a folder that is renamed meanwhile', () => {
    const chaptersId = FileNodeId.create('880e8400-e29b-41d4-a716-330000000005');
    const chaptersAt = (folderPath: string) =>
      fileNodeRepo2.save(new FileNode(chaptersId, projectId2, rootFolderId2, folderPath.slice(1), FileNodeType.create('folder'), FilePath.create(folderPath)));
    const create = () =>
      new CreateFileUseCase(projectMemberRepo2, fileNodeRepo2, documentRepo2, new InMemoryAssetRepository(), fileStore2, new InMemoryAuditLogRepository())
        .execute(actorId2, projectId2, chaptersId, 'new.adoc', MimeType.create('text/asciidoc'), Buffer.from('text'));

    /** Renames the folder right after each look at it, up to a number of times. */
    const renameAfterLook = (times: number) => {
      const findById = fileNodeRepo2.findById.bind(fileNodeRepo2);
      let renames = 0;
      fileNodeRepo2.findById = async (id) => {
        const node = await findById(id);
        if (renames < times) await chaptersAt(`/renamed${++renames}`);
        return node;
      };
    };

    it('is created at the new path, on disk and in the tree', async () => {
      await chaptersAt('/chapters');
      renameAfterLook(1);

      const result = await create();

      expect(result).toMatchObject({ success: true, value: { path: FilePath.create('/renamed1/new.adoc') } });
      expect(String(await fileStore2.read(projectId2, FilePath.create('/renamed1/new.adoc')))).toBe('text');
      expect(await fileStore2.read(projectId2, FilePath.create('/chapters/new.adoc'))).toBeNull();
    });

    it('is not created when the folder never rests', async () => {
      await chaptersAt('/chapters');
      renameAfterLook(100);

      expect(await create()).toMatchObject({ success: false, error: { name: 'FileNodeNotFoundError' } });
      expect(await fileNodeRepo2.findByParentId(chaptersId)).toEqual([]);
    });
  });
});
