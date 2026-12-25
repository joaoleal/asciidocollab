import { MoveFileUseCase } from '../../../src/use-cases/file-tree/move-file';
import { InMemoryProjectMemberRepository } from '../../ports/project/in-memory-project-member.repository';
import { InMemoryFileNodeRepository } from '../../ports/file-tree/in-memory-file-node.repository';
import { InMemoryProjectFileStore } from '../../ports/storage/in-memory-project-file-store';
import { InMemoryAuditLogRepository } from '../../ports/admin/in-memory-audit-log.repository';
import { InMemoryProjectRepository } from '../../ports/project/in-memory-project.repository';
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
import { FileNodeNotFoundError } from '../../../src/errors/file-tree/file-node-not-found';
import { FileConflictError } from '../../../src/errors/file-tree/file-conflict';
import { CannotDeleteRootFolderError } from '../../../src/errors/file-tree/cannot-delete-root-folder';

describe('MoveFileUseCase', () => {
  let projectRepo: InMemoryProjectRepository;
  let projectMemberRepo: InMemoryProjectMemberRepository;
  let fileNodeRepo: InMemoryFileNodeRepository;
  let fileStore: InMemoryProjectFileStore;
  let auditLogRepo: InMemoryAuditLogRepository;
  let useCase: MoveFileUseCase;

  const actorId = UserId.create('550e8400-e29b-41d4-a716-446655440001');
  const projectId = ProjectId.create('770e8400-e29b-41d4-a716-446655440003');
  const rootFolderId = FileNodeId.create('880e8400-e29b-41d4-a716-446655440004');
  const subFolderId = FileNodeId.create('990e8400-e29b-41d4-a716-446655440005');
  const fileNodeId = FileNodeId.create('aa0e8400-e29b-41d4-a716-446655440006');
  const filePath = FilePath.create('/test.adoc');
  const fileContent = Buffer.from('hello');

  beforeEach(async () => {
    projectRepo = new InMemoryProjectRepository();
    projectMemberRepo = new InMemoryProjectMemberRepository();
    fileNodeRepo = new InMemoryFileNodeRepository();
    fileStore = new InMemoryProjectFileStore();
    auditLogRepo = new InMemoryAuditLogRepository();

    useCase = new MoveFileUseCase(projectMemberRepo, fileNodeRepo, fileStore, auditLogRepo);

    const project = new Project(projectId, ProjectName.create('Test'), null, [], rootFolderId);
    await projectRepo.save(project);

    const rootFolder = new FileNode(rootFolderId, projectId, null, 'Test', FileNodeType.create('folder'), FilePath.create('/'));
    await fileNodeRepo.save(rootFolder);

    const subFolder = new FileNode(subFolderId, projectId, rootFolderId, 'sub', FileNodeType.create('folder'), FilePath.create('/sub'));
    await fileNodeRepo.save(subFolder);

    const fileNode = new FileNode(fileNodeId, projectId, rootFolderId, 'test.adoc', FileNodeType.create('file'), filePath);
    await fileNodeRepo.save(fileNode);
    await fileStore.write(projectId, filePath, fileContent);

    const member = new ProjectMember(projectId, actorId, Role.create('editor'));
    await projectMemberRepo.addMember(member);
  });

  it('updates FileNode parentId + path and calls fileStore.move', async () => {
    const result = await useCase.execute(actorId, projectId, fileNodeId, subFolderId);
    expect(result.success).toBe(true);
    if (result.success) {
      const updated = await fileNodeRepo.findById(fileNodeId);
      expect(updated?.parentId?.value).toBe(subFolderId.value);
      expect(updated?.path.value).toBe('/sub/test.adoc');
    }
  });

  it('gives the file its new name in the same move', async () => {
    const result = await useCase.execute(actorId, projectId, fileNodeId, subFolderId, undefined, 'renamed.adoc');
    expect(result).toMatchObject({ success: true, value: { mainFileCleared: false } });
    const updated = await fileNodeRepo.findById(fileNodeId);
    expect([updated?.name, updated?.path.value]).toEqual(['renamed.adoc', '/sub/renamed.adoc']);
    expect(await fileStore.read(projectId, FilePath.create('/sub/renamed.adoc'))).toEqual(fileContent);
    expect(await fileStore.read(projectId, filePath)).toBeNull();
  });

  it('refuses a new name no file may have, moving nothing', async () => {
    const result = await useCase.execute(actorId, projectId, fileNodeId, subFolderId, undefined, 'a/b.adoc');
    expect(result.success).toBe(false);
    const kept = await fileNodeRepo.findById(fileNodeId);
    expect(kept?.path.value).toBe('/test.adoc');
    expect(await fileStore.read(projectId, filePath)).toEqual(fileContent);
  });

  /** Where the file is, in the tree and in the store. */
  async function whereTheFileIs() {
    const node = await fileNodeRepo.findById(fileNodeId);
    const stored: string[] = [];
    for (const place of ['/test.adoc', '/renamed.adoc', '/sub/test.adoc', '/sub/renamed.adoc', '/sub/deep.adoc', '/other/deep.adoc']) {
      if ((await fileStore.read(projectId, FilePath.create(place))) !== null) stored.push(place);
    }
    return { node: [node?.name, node?.path.value, node?.parentId?.value], stored };
  }

  it('keeps the old name and folder when the new name is taken in the target folder', async () => {
    const takenPath = FilePath.create('/sub/renamed.adoc');
    await fileNodeRepo.save(new FileNode(FileNodeId.create('bb0e8400-e29b-41d4-a716-446655440008'), projectId, subFolderId, 'renamed.adoc', FileNodeType.create('file'), takenPath));
    await fileStore.write(projectId, takenPath, Buffer.from('taken'));
    const before = await whereTheFileIs();

    const result = await useCase.execute(actorId, projectId, fileNodeId, subFolderId, undefined, 'renamed.adoc');

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(FileConflictError);
    expect(await whereTheFileIs()).toEqual(before);
    expect(await auditLogRepo.findAll()).toEqual([]);
  });

  it('puts the file back when its new place can not be saved', async () => {
    const before = await whereTheFileIs();
    fileNodeRepo.relocate = async () => {
      throw new Error('database down');
    };
    await expect(useCase.execute(actorId, projectId, fileNodeId, subFolderId, undefined, 'renamed.adoc')).rejects.toThrow('database down');
    expect(await whereTheFileIs()).toEqual(before);
    expect(await auditLogRepo.findAll()).toEqual([]);
  });

  it('moves nothing when the files of the folder can not be listed', async () => {
    const before = await whereTheFileIs();
    await fileStore.write(projectId, FilePath.create('/sub/deep.adoc'), Buffer.from('deep'));
    fileNodeRepo.findByParentId = async () => {
      throw new Error('database down');
    };
    await expect(useCase.execute(actorId, projectId, subFolderId, rootFolderId, undefined, 'other')).rejects.toThrow('database down');
    expect(await whereTheFileIs()).toEqual({ ...before, stored: [...before.stored, '/sub/deep.adoc'] });
  });

  it('finishes the move when the database saved it but its answer was lost', async () => {
    const relocate = fileNodeRepo.relocate.bind(fileNodeRepo);
    fileNodeRepo.relocate = async (node, previousPath) => {
      await relocate(node, previousPath);
      throw new Error('connection lost');
    };
    const result = await useCase.execute(actorId, projectId, fileNodeId, subFolderId, undefined, 'renamed.adoc');
    expect(result.success).toBe(true);
    expect(await whereTheFileIs()).toEqual({ node: ['renamed.adoc', '/sub/renamed.adoc', subFolderId.value], stored: ['/sub/renamed.adoc'] });
  });

  describe('while the database is away', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it.each<[string, string | undefined, () => Promise<never>]>([
      ['a move', undefined, () => Promise.reject(new Error('still down'))],
      ['a move whose questions hang', undefined, () => new Promise(() => {})],
      ['a move under a new name', 'renamed.adoc', () => Promise.reject(new Error('still down'))],
    ])('puts the file back within three seconds and logs which one it was: %s', async (_what, newName, answer) => {
      const logger = { warn: jest.fn() };
      fileNodeRepo.relocate = async () => {
        fileNodeRepo.findById = answer;
        throw new Error('connection lost');
      };
      const logged = new MoveFileUseCase(projectMemberRepo, fileNodeRepo, fileStore, auditLogRepo, logger);
      const moving = logged.execute(actorId, projectId, fileNodeId, subFolderId, undefined, newName).catch((error: unknown) => error);
      await jest.advanceTimersByTimeAsync(3000);
      expect(await fileStore.read(projectId, filePath)).toEqual(fileContent);
      expect(await moving).toEqual(new Error('connection lost'));
      expect(logger.warn.mock.calls).toEqual([[
        expect.stringMatching(/did not say whether/),
        { projectId: projectId.value, fileNodeId: fileNodeId.value, from: '/test.adoc', to: `/sub/${newName ?? 'test.adoc'}` },
      ]]);
    });

    it.each([[true, '/sub/test.adoc'], [false, '/test.adoc']])('asks again until it is back (saved: %s)', async (saved, place) => {
      const relocate = fileNodeRepo.relocate.bind(fileNodeRepo);
      const findById = fileNodeRepo.findById.bind(fileNodeRepo);
      let refusals = 3;
      fileNodeRepo.relocate = async (node, previousPath) => {
        if (saved) await relocate(node, previousPath);
        fileNodeRepo.findById = async (id) => {
          refusals -= 1;
          if (refusals >= 0) throw new Error('still down');
          return findById(id);
        };
        throw new Error('connection lost');
      };
      const moving = useCase.execute(actorId, projectId, fileNodeId, subFolderId).then(({ success }) => success, () => false);
      await jest.advanceTimersByTimeAsync(3000);
      expect(await moving).toBe(saved);
      expect(await whereTheFileIs()).toMatchObject({ node: ['test.adoc', place, expect.any(String)], stored: [place] });
    });
  });

  it('says so when the file could not be put back either', async () => {
    const logger = { warn: jest.fn() };
    const move = fileStore.move.bind(fileStore);
    fileStore.move = async (project, from, to) => {
      if (to.value === '/test.adoc') throw new Error('disk down');
      return move(project, from, to);
    };
    fileNodeRepo.relocate = async () => {
      throw new Error('database down');
    };
    const logged = new MoveFileUseCase(projectMemberRepo, fileNodeRepo, fileStore, auditLogRepo, logger);
    await expect(logged.execute(actorId, projectId, fileNodeId, subFolderId)).rejects.toThrow('database down');
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('clears the main file when its new name is no AsciiDoc document’s', async () => {
    const project = await projectRepo.findById(projectId);
    if (project === null) throw new Error('no project');
    project.setMainFile(fileNodeId);
    await projectRepo.save(project);
    const withProject = new MoveFileUseCase(projectMemberRepo, fileNodeRepo, fileStore, auditLogRepo, undefined, undefined, undefined, undefined, projectRepo);
    const result = await withProject.execute(actorId, projectId, fileNodeId, subFolderId, undefined, 'notes.txt');
    expect(result).toMatchObject({ success: true, value: { mainFileCleared: true } });
    const cleared = await projectRepo.findById(projectId);
    expect(cleared?.mainFileNodeId).toBeNull();
  });

  it('records a file.moved audit log with from/to metadata', async () => {
    const result = await useCase.execute(actorId, projectId, fileNodeId, subFolderId);
    expect(result.success).toBe(true);

    const logs = await auditLogRepo.findByProjectId(projectId);
    expect(logs).toHaveLength(1);
    expect(logs[0].action).toBe('file.moved');
    expect(logs[0].resourceId).toBe(fileNodeId.value);
    expect(logs[0].metadata.from).toBe('/test.adoc');
    expect(logs[0].metadata.to).toBe('/sub/test.adoc');
  });

  it('returns FileConflictError on destination conflict', async () => {
    const existingId = FileNodeId.create('bb0e8400-e29b-41d4-a716-446655440007');
    const existingPath = FilePath.create('/sub/test.adoc');
    const existing = new FileNode(existingId, projectId, subFolderId, 'test.adoc', FileNodeType.create('file'), existingPath);
    await fileNodeRepo.save(existing);
    await fileStore.write(projectId, existingPath, Buffer.from('existing'));

    const result = await useCase.execute(actorId, projectId, fileNodeId, subFolderId);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(FileConflictError);
    }
  });

  it('cannot move root folder', async () => {
    const result = await useCase.execute(actorId, projectId, rootFolderId, subFolderId);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(CannotDeleteRootFolderError);
    }
  });

  it('updates descendant FileNode paths in DB when moving a folder', async () => {
    const sourceId = FileNodeId.create('cc0e8400-e29b-41d4-a716-446655440020');
    const utilitiesId = FileNodeId.create('cc0e8400-e29b-41d4-a716-446655440021');
    const helperFileId = FileNodeId.create('cc0e8400-e29b-41d4-a716-446655440022');
    const libraryId = FileNodeId.create('cc0e8400-e29b-41d4-a716-446655440023');

    const sourceFolder = new FileNode(sourceId, projectId, rootFolderId, 'src', FileNodeType.create('folder'), FilePath.create('/src'));
    await fileNodeRepo.save(sourceFolder);
    await fileStore.createDirectory(projectId, FilePath.create('/src'));

    const utilitiesFolder = new FileNode(utilitiesId, projectId, sourceId, 'utils', FileNodeType.create('folder'), FilePath.create('/src/utils'));
    await fileNodeRepo.save(utilitiesFolder);
    await fileStore.createDirectory(projectId, FilePath.create('/src/utils'));

    const helperFile = new FileNode(helperFileId, projectId, utilitiesId, 'helper.adoc', FileNodeType.create('file'), FilePath.create('/src/utils/helper.adoc'));
    await fileNodeRepo.save(helperFile);
    await fileStore.write(projectId, FilePath.create('/src/utils/helper.adoc'), Buffer.from('helper'));

    const libraryFolder = new FileNode(libraryId, projectId, rootFolderId, 'lib', FileNodeType.create('folder'), FilePath.create('/lib'));
    await fileNodeRepo.save(libraryFolder);
    await fileStore.createDirectory(projectId, FilePath.create('/lib'));

    // Move /src/utils -> /lib/utils
    const result = await useCase.execute(actorId, projectId, utilitiesId, libraryId);
    expect(result.success).toBe(true);

    const updatedHelper = await fileNodeRepo.findById(helperFileId);
    expect(updatedHelper?.path.value).toBe('/lib/utils/helper.adoc');
  });

  it('records an authz.denied audit log entry for a non-member', async () => {
    const nonMemberId = UserId.create('550e8400-e29b-41d4-a716-446655440009');
    const result = await useCase.execute(nonMemberId, projectId, fileNodeId, subFolderId);
    expect(result.success).toBe(false);

    const entries = await auditLogRepo.findAll();
    expect(entries).toHaveLength(1);
    expect(entries[0].action).toBe('authz.denied');
    expect(entries[0].resourceType).toBe('FileNode');
    expect(entries[0].resourceId).toBe(fileNodeId.value);
    expect(entries[0].metadata.reason).toBe('not_a_project_member');
  });

  it('denies a viewer and records insufficient_role', async () => {
    const viewerId = UserId.create('550e8400-e29b-41d4-a716-44665544000a');
    await projectMemberRepo.addMember(new ProjectMember(projectId, viewerId, Role.create('viewer')));
    const result = await useCase.execute(viewerId, projectId, fileNodeId, subFolderId);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.name).toBe('PermissionDeniedError');
    const entries = await auditLogRepo.findAll();
    expect(entries[0].metadata.reason).toBe('insufficient_role');
  });

  it('returns FileNodeNotFoundError when fileNode belongs to a different project', async () => {
    const otherProjectId = ProjectId.create('ff0e8400-e29b-41d4-a716-446655440099');
    const alienNodeId = FileNodeId.create('ee0e8400-e29b-41d4-a716-446655440011');
    const alienParentId = FileNodeId.create('ee0e8400-e29b-41d4-a716-446655440019');
    const alienNode = new FileNode(
      alienNodeId,
      otherProjectId,
      alienParentId,
      'alien.adoc',
      FileNodeType.create('file'),
      FilePath.create('/alien.adoc'),
    );
    await fileNodeRepo.save(alienNode);

    const result = await useCase.execute(actorId, projectId, alienNodeId, subFolderId);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(FileNodeNotFoundError);
    }
  });

  it('returns FileNodeNotFoundError when newParent belongs to a different project', async () => {
    const otherProjectId = ProjectId.create('ff0e8400-e29b-41d4-a716-446655440099');
    const alienFolderId = FileNodeId.create('ee0e8400-e29b-41d4-a716-446655440012');
    const alienFolder = new FileNode(
      alienFolderId,
      otherProjectId,
      null,
      'alienfolder',
      FileNodeType.create('folder'),
      FilePath.create('/alienfolder'),
    );
    await fileNodeRepo.save(alienFolder);

    const result = await useCase.execute(actorId, projectId, fileNodeId, alienFolderId);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(FileNodeNotFoundError);
    }
  });

  test('a failed audit write does NOT fail the operation and is logged', async () => {
    const throwingAudit = { save: jest.fn().mockRejectedValue(new Error('audit db down')) } as never;
    const logger = { warn: jest.fn() };

    const resilientUseCase = new MoveFileUseCase(projectMemberRepo, fileNodeRepo, fileStore, throwingAudit, logger);

    const result = await resilientUseCase.execute(actorId, projectId, fileNodeId, subFolderId);
    expect(result.success).toBe(true);
    expect(logger.warn).toHaveBeenCalled();
  });
});

describe('MoveFileUseCase — reference rewrite + main-file consistency', () => {
  const actor = UserId.create('550e8400-e29b-41d4-a716-446655440001');
  const project = ProjectId.create('770e8400-e29b-41d4-a716-446655440003');
  const rootId = FileNodeId.create('880e8400-e29b-41d4-a716-446655440004');
  const sharedDirectoryId = FileNodeId.create('880e8400-e29b-41d4-a716-44665544000a');
  const chaptersDirectoryId = FileNodeId.create('990e8400-e29b-41d4-a716-446655440005');
  const bookId = FileNodeId.create('aa0e8400-e29b-41d4-a716-446655440006');
  const introId = FileNodeId.create('bb0e8400-e29b-41d4-a716-446655440007');

  const BOOK = '= Book\n\ninclude::chapters/intro.adoc[]\n\nSee xref:chapters/intro.adoc#start[Intro].\n';

  let memberRepo: InMemoryProjectMemberRepository;
  let fileNodeRepo: InMemoryFileNodeRepository;
  let fileStore: InMemoryProjectFileStore;
  let auditLogRepo: InMemoryAuditLogRepository;
  let projectRepo: InMemoryProjectRepository;
  let projectEntity: Project;

  function buildUseCase(): MoveFileUseCase {
    return new MoveFileUseCase(memberRepo, fileNodeRepo, fileStore, auditLogRepo);
  }

  beforeEach(async () => {
    memberRepo = new InMemoryProjectMemberRepository();
    fileNodeRepo = new InMemoryFileNodeRepository();
    fileStore = new InMemoryProjectFileStore();
    auditLogRepo = new InMemoryAuditLogRepository();
    projectRepo = new InMemoryProjectRepository();

    projectEntity = new Project(project, ProjectName.create('Book'), null, [], rootId);
    await projectRepo.save(projectEntity);

    await fileNodeRepo.save(new FileNode(rootId, project, null, 'Root', FileNodeType.create('folder'), FilePath.create('/')));
    await fileNodeRepo.save(new FileNode(chaptersDirectoryId, project, rootId, 'chapters', FileNodeType.create('folder'), FilePath.create('/chapters')));
    await fileNodeRepo.save(new FileNode(sharedDirectoryId, project, rootId, 'shared', FileNodeType.create('folder'), FilePath.create('/shared')));
    await fileNodeRepo.save(new FileNode(bookId, project, rootId, 'book.adoc', FileNodeType.create('file'), FilePath.create('/book.adoc')));
    await fileNodeRepo.save(new FileNode(introId, project, chaptersDirectoryId, 'intro.adoc', FileNodeType.create('file'), FilePath.create('/chapters/intro.adoc')));
    await fileStore.write(project, FilePath.create('/book.adoc'), Buffer.from(BOOK));
    await fileStore.write(project, FilePath.create('/chapters/intro.adoc'), Buffer.from('[[start]]\n= Intro\n'));
    await fileStore.createDirectory(project, FilePath.create('/shared'));
    await memberRepo.addMember(new ProjectMember(project, actor, Role.create('editor')));
  });

  it('rewrites include:: and xref: paths in other files when a referenced file moves', async () => {
    const useCase = await buildUseCase();
    const result = await useCase.execute(actor, project, introId, sharedDirectoryId);
    expect(result.success).toBe(true);

    const book = (await fileStore.read(project, FilePath.create('/book.adoc')))!.toString('utf8');
    expect(book).toContain('include::shared/intro.adoc[]');
    expect(book).toContain('xref:shared/intro.adoc#start[Intro]');
    expect(book).not.toContain('chapters/intro.adoc');
  });

  it('follows a file that is moved and renamed at once in the files around it and in itself', async () => {
    await fileStore.write(project, FilePath.create('/chapters/intro.adoc'), Buffer.from('[[start]]\n= Intro\n\nSee xref:intro.adoc#start[above].\n'));
    const result = await buildUseCase().execute(actor, project, introId, sharedDirectoryId, undefined, 'opening.adoc');
    expect(result).toMatchObject({ success: true, value: { referenceWarnings: [] } });
    expect((await fileStore.read(project, FilePath.create('/book.adoc')))!.toString('utf8')).toBe(BOOK.replaceAll('chapters/intro.adoc', 'shared/opening.adoc'));
    expect((await fileStore.read(project, FilePath.create('/shared/opening.adoc')))!.toString('utf8')).toContain('xref:opening.adoc#start[above]');
  });

  it('follows a folder that is moved and renamed at once, also where its own files name it', async () => {
    const twoId = FileNodeId.create('bb0e8400-e29b-41d4-a716-446655440017');
    await fileNodeRepo.save(new FileNode(twoId, project, chaptersDirectoryId, 'two.adoc', FileNodeType.create('file'), FilePath.create('/chapters/two.adoc')));
    await fileStore.write(project, FilePath.create('/chapters/two.adoc'), Buffer.from('xref:../chapters/intro.adoc#start[one] xref:intro.adoc#start[two]\n'));
    const result = await buildUseCase().execute(actor, project, chaptersDirectoryId, sharedDirectoryId, undefined, 'parts');
    expect(result).toMatchObject({ success: true, value: { referenceWarnings: [] } });
    const two = await fileNodeRepo.findById(twoId);
    expect(two?.path.value).toBe('/shared/parts/two.adoc');
    expect((await fileStore.read(project, FilePath.create('/book.adoc')))!.toString('utf8')).toBe(BOOK.replaceAll('chapters/', 'shared/parts/'));
    expect((await fileStore.read(project, FilePath.create('/shared/parts/two.adoc')))!.toString('utf8')).toBe('xref:intro.adoc#start[one] xref:intro.adoc#start[two]\n');
  });

  it('reports a reference it had to leave, so the caller can say why', async () => {
    const oddFolderId = FileNodeId.create('880e8400-e29b-41d4-a716-44665544000b');
    await fileNodeRepo.save(new FileNode(oddFolderId, project, rootId, 'a%41', FileNodeType.create('folder'), FilePath.create('/a%41')));
    await fileStore.createDirectory(project, FilePath.create('/a%41'));

    const result = await buildUseCase().execute(actor, project, introId, oddFolderId);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.value.referenceWarnings.map((warning) => warning.message)).toEqual([
        expect.stringMatching(/^book\.adoc still refers to "chapters\/intro\.adoc": /),
        expect.stringMatching(/^book\.adoc still refers to "chapters\/intro\.adoc": /),
      ]);
    }
    expect((await fileStore.read(project, FilePath.create('/book.adoc')))!.toString('utf8')).toBe(BOOK);
  });

  it('keeps the project main-file configuration pointing at the moved file', async () => {
    projectEntity.setMainFile(introId);
    await projectRepo.save(projectEntity);

    const useCase = await buildUseCase();
    const result = await useCase.execute(actor, project, introId, sharedDirectoryId);
    expect(result.success).toBe(true);
    if (result.success) expect(result.value.mainFileCleared).toBe(false);

    const reloaded = await projectRepo.findById(project);
    expect(reloaded!.mainFileNodeId!.value).toBe(introId.value);
  });

  it('rewrites references with the default constructor (no separate opt-in)', async () => {
    // The structural rules are domain-owned and always available, so a plain
    // MoveFileUseCase (no extra dependencies) rewrites references too.
    const plain = new MoveFileUseCase(memberRepo, fileNodeRepo, fileStore, auditLogRepo);
    const result = await plain.execute(actor, project, introId, sharedDirectoryId);
    expect(result.success).toBe(true);
    const book = (await fileStore.read(project, FilePath.create('/book.adoc')))!.toString('utf8');
    expect(book).toContain('include::shared/intro.adoc[]');
    expect(book).not.toContain('chapters/intro.adoc');
  });
});
