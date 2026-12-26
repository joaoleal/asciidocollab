import { SaveDocumentContentUseCase } from '../../../src/use-cases/content/save-document-content';
import { InMemoryProjectMemberRepository } from '../../ports/project/in-memory-project-member.repository';
import { InMemoryFileNodeRepository } from '../../ports/file-tree/in-memory-file-node.repository';
import { InMemoryDocumentRepository } from '../../ports/file-tree/in-memory-document.repository';
import { InMemoryProjectFileStore } from '../../ports/storage/in-memory-project-file-store';
import { InMemoryProjectRepository } from '../../ports/project/in-memory-project.repository';
import { InMemoryCollaborationSessionRepository } from '../../ports/project/in-memory-collaboration-session-repository';
import { ActiveCollaborationSessionError } from '../../../src/errors/content/active-collaboration-session';
import { CollaborativeDocumentUnavailableError } from '../../../src/errors/content/collaborative-document-unavailable';
import { ApplyOutcomeUnknownError } from '../../../src/errors/content/apply-outcome-unknown';
import { TextChangedError } from '../../../src/errors/content/text-changed';
import { textVersion } from '../../../src/text/text-version';
import type { CollaborativeContentSaver } from '../../../src/ports/storage/collaborative-content-saver';
import { Project } from '../../../src/entities/project';
import { ProjectMember } from '../../../src/entities/project-member';
import { FileNode } from '../../../src/entities/file-node';
import { Document } from '../../../src/entities/document';
import { UserId } from '../../../src/value-objects/ids/user-id';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { FileNodeId } from '../../../src/value-objects/ids/file-node-id';
import { DocumentId } from '../../../src/value-objects/ids/document-id';
import { ProjectName } from '../../../src/value-objects/project/project-name';
import { Role } from '../../../src/value-objects/identity/role';
import { FileNodeType } from '../../../src/value-objects/files/file-node-type';
import { FilePath } from '../../../src/value-objects/files/file-path';
import { MimeType } from '../../../src/value-objects/files/mime-type';
import { ContentId } from '../../../src/value-objects/ids/content-id';
import { YjsStateId } from '../../../src/value-objects/ids/yjs-state-id';
import { PermissionDeniedError } from '../../../src/errors/common/permission-denied';
import { FileNodeNotFoundError } from '../../../src/errors/file-tree/file-node-not-found';
import { InMemoryCollaborativeContentWriter } from '../../ports/storage/in-memory-collaborative-content-writer';
import { InMemoryAuditLogRepository } from '../../ports/admin/in-memory-audit-log.repository';

describe('SaveDocumentContentUseCase', () => {
  let projectRepo: InMemoryProjectRepository;
  let projectMemberRepo: InMemoryProjectMemberRepository;
  let fileNodeRepo: InMemoryFileNodeRepository;
  let documentRepo: InMemoryDocumentRepository;
  let fileStore: InMemoryProjectFileStore;
  let useCase: SaveDocumentContentUseCase;

  const actorId = UserId.create('550e8400-e29b-41d4-a716-446655440001');
  const nonMemberId = UserId.create('550e8400-e29b-41d4-a716-446655440009');
  const projectId = ProjectId.create('770e8400-e29b-41d4-a716-446655440003');
  const rootFolderId = FileNodeId.create('880e8400-e29b-41d4-a716-446655440004');
  const fileNodeId = FileNodeId.create('aa0e8400-e29b-41d4-a716-446655440006');
  const documentId = DocumentId.create('bb0e8400-e29b-41d4-a716-446655440007');
  const filePath = FilePath.create('/test.adoc');
  const initialContent = Buffer.from('= Hello\nWorld');
  const newContent = Buffer.from('= Updated\nContent');

  beforeEach(async () => {
    projectRepo = new InMemoryProjectRepository();
    projectMemberRepo = new InMemoryProjectMemberRepository();
    fileNodeRepo = new InMemoryFileNodeRepository();
    documentRepo = new InMemoryDocumentRepository(fileNodeRepo);
    fileStore = new InMemoryProjectFileStore();

    useCase = new SaveDocumentContentUseCase(projectMemberRepo, fileNodeRepo, documentRepo, fileStore, new InMemoryAuditLogRepository());

    const project = new Project(projectId, ProjectName.create('Test'), null, [], rootFolderId);
    await projectRepo.save(project);

    const rootFolder = new FileNode(rootFolderId, projectId, null, 'Test', FileNodeType.create('folder'), FilePath.create('/'));
    await fileNodeRepo.save(rootFolder);

    const fileNode = new FileNode(fileNodeId, projectId, rootFolderId, 'test.adoc', FileNodeType.create('file'), filePath);
    await fileNodeRepo.save(fileNode);

    const document = new Document(
      documentId,
      fileNodeId,
      ContentId.create('cc0e8400-e29b-41d4-a716-446655440008'),
      YjsStateId.create('dd0e8400-e29b-41d4-a716-446655440009'),
      MimeType.create('text/asciidoc'),
    );
    await documentRepo.save(document);

    await fileStore.write(projectId, filePath, initialContent);

    const member = new ProjectMember(projectId, actorId, Role.create('editor'));
    await projectMemberRepo.addMember(member);
  });

  it('saves content successfully', async () => {
    const result = await useCase.execute(actorId, projectId, fileNodeId, newContent);
    expect(result.success).toBe(true);
  });

  it('subsequent read returns new content', async () => {
    await useCase.execute(actorId, projectId, fileNodeId, newContent);
    const stored = await fileStore.read(projectId, filePath);
    expect(stored).toEqual(newContent);
  });

  describe('when the editor, which knows one kind of line break, saves a file that has another', () => {
    it.each([
      ['Windows line endings', 'one\r\ntwo\r\nthree\r\n', 'one\ntwo\nXthree\nnew\n', 'one\r\ntwo\r\nXthree\r\nnew\r\n'],
      ['the ending of every line where they are mixed', 'one\r\ntwo\nthree\r\n', 'one\ntwo\nXthree\n', 'one\r\ntwo\nXthree\r\n'],
      ['the endings that the content brings itself', 'one\r\ntwo\r\n', 'one\ntwo\r\n', 'one\ntwo\r\n'],
      ['Windows line endings that are new to the file', 'one\ntwo\n', 'one\r\ntwo\r\n', 'one\r\ntwo\r\n'],
    ])('keeps %s', async (_what, before, sent, after) => {
      await fileStore.write(projectId, filePath, Buffer.from(before));
      const result = await useCase.execute(actorId, projectId, fileNodeId, Buffer.from(sent));
      expect(result.success).toBe(true);
      const stored = await fileStore.read(projectId, filePath);
      expect(stored?.toString('utf8')).toBe(after);
    });
  });

  it('returns PermissionDeniedError for non-member', async () => {
    const result = await useCase.execute(nonMemberId, projectId, fileNodeId, newContent);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(PermissionDeniedError);
    }
  });

  it('returns FileNodeNotFoundError for unknown node', async () => {
    const unknownId = FileNodeId.create('ff0e8400-e29b-41d4-a716-446655440099');
    const result = await useCase.execute(actorId, projectId, unknownId, newContent);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(FileNodeNotFoundError);
    }
  });

  it('returns FileNodeNotFoundError for a file node with no backing Document', async () => {
    const assetNodeId = FileNodeId.create('aa1e8400-e29b-41d4-a716-446655440016');
    const assetPath = FilePath.create('/logo.png');
    await fileNodeRepo.save(
      new FileNode(assetNodeId, projectId, rootFolderId, 'logo.png', FileNodeType.create('file'), assetPath),
    );

    const result = await useCase.execute(actorId, projectId, assetNodeId, newContent);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(FileNodeNotFoundError);
    }
    expect(await fileStore.read(projectId, assetPath)).toBeNull();
  });

  it('rejects write when fileNodeId belongs to a different project', async () => {
    const otherProjectId = ProjectId.create('ee0e8400-e29b-41d4-a716-446655440099');
    const otherRootId = FileNodeId.create('ee0e8400-e29b-41d4-a716-446655440098');
    const otherFileNodeId = FileNodeId.create('ff0e8400-e29b-41d4-a716-446655440099');
    const foreignRoot = new FileNode(
      otherRootId,
      otherProjectId,
      null,
      'Other',
      FileNodeType.create('folder'),
      FilePath.create('/'),
    );
    await fileNodeRepo.save(foreignRoot);
    const foreignNode = new FileNode(
      otherFileNodeId,
      otherProjectId,
      otherRootId,
      'foreign.adoc',
      FileNodeType.create('file'),
      FilePath.create('/foreign.adoc'),
    );
    await fileNodeRepo.save(foreignNode);
    // Also create a Document for the foreign node so the use case can reach the
    // ownership check (without this the document lookup returns null first).
    const foreignDocument = new Document(
      DocumentId.create('ee0e8400-e29b-41d4-a716-446655440097'),
      otherFileNodeId,
      ContentId.create('ee0e8400-e29b-41d4-a716-446655440096'),
      YjsStateId.create('ee0e8400-e29b-41d4-a716-446655440095'),
      MimeType.create('text/asciidoc'),
    );
    await documentRepo.save(foreignDocument);

    const result = await useCase.execute(actorId, projectId, otherFileNodeId, newContent);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(FileNodeNotFoundError);
    }
  });

  it('returns a failed Result (not throws) and does not update DB ContentId when disk write fails', async () => {
    const failingStore = {
      read: jest.fn().mockResolvedValue(Buffer.from('before')),
      write: jest.fn().mockRejectedValue(new Error('disk full')),
    } as unknown as typeof fileStore;

    const useCaseWithFailingStore = new SaveDocumentContentUseCase(
      projectMemberRepo,
      fileNodeRepo,
      documentRepo,
      failingStore,
      new InMemoryAuditLogRepository(),
    );

    const documentBefore = await documentRepo.findByFileNodeId(fileNodeId);
    const contentIdBefore = documentBefore?.contentId.value;

    // Must return a Result, not throw
    const result = await useCaseWithFailingStore.execute(actorId, projectId, fileNodeId, newContent);
    expect(result.success).toBe(false);

    // DB ContentId must not have changed
    const documentAfter = await documentRepo.findByFileNodeId(fileNodeId);
    expect(documentAfter?.contentId.value).toBe(contentIdBefore);
  });
});

/**
 * A PDF theme is an ordinary project document. This feature adds an editor for it, not a storage
 * path — so the save route, the permission checks, the size limit and the content-version bump that
 * feeds the audit trail must all apply to it unchanged (FR-022, FR-023). These assert that
 * INHERITANCE rather than a mechanism of the theme editor's own: if a theme ever acquires special
 * handling in the save path, they fail.
 */
describe('SaveDocumentContentUseCase — a theme is an ordinary document', () => {
  let projectMemberRepo: InMemoryProjectMemberRepository;
  let fileNodeRepo: InMemoryFileNodeRepository;
  let documentRepo: InMemoryDocumentRepository;
  let fileStore: InMemoryProjectFileStore;
  let useCase: SaveDocumentContentUseCase;

  const actorId = UserId.create('550e8400-e29b-41d4-a716-446655440001');
  const outsiderId = UserId.create('550e8400-e29b-41d4-a716-446655440009');
  const projectId = ProjectId.create('770e8400-e29b-41d4-a716-446655440013');
  const rootFolderId = FileNodeId.create('880e8400-e29b-41d4-a716-446655440014');
  const themeNodeId = FileNodeId.create('aa0e8400-e29b-41d4-a716-446655440016');
  const themeDocumentId = DocumentId.create('bb0e8400-e29b-41d4-a716-446655440017');
  const themePath = FilePath.create('/branding/corporate-theme.yml');
  const originalContentId = ContentId.create('cc0e8400-e29b-41d4-a716-446655440018');
  const themeYaml = Buffer.from('page:\n  layout: landscape\n');

  beforeEach(async () => {
    projectMemberRepo = new InMemoryProjectMemberRepository();
    fileNodeRepo = new InMemoryFileNodeRepository();
    documentRepo = new InMemoryDocumentRepository(fileNodeRepo);
    fileStore = new InMemoryProjectFileStore();
    useCase = new SaveDocumentContentUseCase(projectMemberRepo, fileNodeRepo, documentRepo, fileStore, new InMemoryAuditLogRepository());

    const rootFolder = new FileNode(rootFolderId, projectId, null, 'Test', FileNodeType.create('folder'), FilePath.create('/'));
    await fileNodeRepo.save(rootFolder);
    const themeNode = new FileNode(themeNodeId, projectId, rootFolderId, 'corporate-theme.yml', FileNodeType.create('file'), themePath);
    await fileNodeRepo.save(themeNode);
    await documentRepo.save(
      new Document(themeDocumentId, themeNodeId, originalContentId, YjsStateId.create('dd0e8400-e29b-41d4-a716-446655440019'), MimeType.create('text/yaml')),
    );
    await fileStore.write(projectId, themePath, Buffer.from('page:\n'));
    await projectMemberRepo.addMember(new ProjectMember(projectId, actorId, Role.create('editor')));
  });

  it('saves a theme through the same path as any other document', () => {
    return useCase.execute(actorId, projectId, themeNodeId, themeYaml).then(async (result) => {
      expect(result.success).toBe(true);
      expect(await fileStore.read(projectId, themePath)).toEqual(themeYaml);
    });
  });

  it('bumps the content version, which is what the audit trail records (FR-023)', async () => {
    await useCase.execute(actorId, projectId, themeNodeId, themeYaml);
    const stored = await documentRepo.findByFileNodeId(themeNodeId);
    expect(stored?.contentId.value).not.toBe(originalContentId.value);
  });

  it('refuses a non-member exactly as it would for a prose document (FR-022)', async () => {
    const result = await useCase.execute(outsiderId, projectId, themeNodeId, themeYaml);
    expect(result.success).toBe(false);
  });

  it('applies the same rules to a .yaml theme as a .yml one', async () => {
    const altNodeId = FileNodeId.create('aa0e8400-e29b-41d4-a716-446655440026');
    const altPath = FilePath.create('/alt-theme.yaml');
    await fileNodeRepo.save(new FileNode(altNodeId, projectId, rootFolderId, 'alt-theme.yaml', FileNodeType.create('file'), altPath));
    await documentRepo.save(
      new Document(DocumentId.create('bb0e8400-e29b-41d4-a716-446655440027'), altNodeId, ContentId.create('cc0e8400-e29b-41d4-a716-446655440028'), YjsStateId.create('dd0e8400-e29b-41d4-a716-446655440029'), MimeType.create('text/yaml')),
    );
    await fileStore.write(projectId, altPath, Buffer.from('page:\n'));
    const result = await useCase.execute(actorId, projectId, altNodeId, themeYaml);
    expect(result.success).toBe(true);
  });
});

describe('SaveDocumentContentUseCase — active-session guard', () => {
  const actorId2 = UserId.create('550e8400-e29b-41d4-a716-446655440001');
  const projectId2 = ProjectId.create('770e8400-e29b-41d4-a716-446655440003');
  const rootFolderId2 = FileNodeId.create('880e8400-e29b-41d4-a716-446655440004');
  const fileNodeId2 = FileNodeId.create('aa0e8400-e29b-41d4-a716-446655440006');
  const documentId2 = DocumentId.create('bb0e8400-e29b-41d4-a716-446655440007');
  const filePath2 = FilePath.create('/test.adoc');

  async function buildRepos(withActiveSession: boolean) {
    const projectMemberRepo = new InMemoryProjectMemberRepository();
    const fileNodeRepo = new InMemoryFileNodeRepository();
    const documentRepo = new InMemoryDocumentRepository(fileNodeRepo);
    const fileStore = new InMemoryProjectFileStore();
    const collabSessionRepo = new InMemoryCollaborationSessionRepository();

    const rootFolder = new FileNode(rootFolderId2, projectId2, null, 'root', FileNodeType.create('folder'), FilePath.create('/'));
    await fileNodeRepo.save(rootFolder);

    const fileNode2 = new FileNode(fileNodeId2, projectId2, rootFolderId2, 'test.adoc', FileNodeType.create('file'), filePath2);
    await fileNodeRepo.save(fileNode2);

    const yjsStateId2 = YjsStateId.create('dd0e8400-e29b-41d4-a716-446655440009');
    const document2 = new Document(
      documentId2,
      fileNodeId2,
      ContentId.create('cc0e8400-e29b-41d4-a716-446655440008'),
      yjsStateId2,
      MimeType.create('text/asciidoc'),
    );
    await documentRepo.save(document2);
    await fileStore.write(projectId2, filePath2, Buffer.from('initial'));

    const member2 = new ProjectMember(projectId2, actorId2, Role.create('editor'));
    await projectMemberRepo.addMember(member2);

    if (withActiveSession) {
      await collabSessionRepo.open(projectId2, documentId2);
    }

    return { projectMemberRepo, fileNodeRepo, documentRepo, fileStore, collabSessionRepo };
  }

  it('(a) active session → returns ActiveCollaborationSessionError without writing', async () => {
    const repos = await buildRepos(true);
    const useCase = new SaveDocumentContentUseCase(
      repos.projectMemberRepo,
      repos.fileNodeRepo,
      repos.documentRepo,
      repos.fileStore,
      new InMemoryAuditLogRepository(),
      repos.collabSessionRepo,
    );

    const result = await useCase.execute(actorId2, projectId2, fileNodeId2, Buffer.from('new content'));

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(ActiveCollaborationSessionError);
    }
    const stored = await repos.fileStore.read(projectId2, filePath2);
    expect(stored?.toString()).toBe('initial');
  });

  it('(b) no active session → write proceeds normally', async () => {
    const repos = await buildRepos(false);
    const useCase = new SaveDocumentContentUseCase(
      repos.projectMemberRepo,
      repos.fileNodeRepo,
      repos.documentRepo,
      repos.fileStore,
      new InMemoryAuditLogRepository(),
      repos.collabSessionRepo,
    );

    const result = await useCase.execute(actorId2, projectId2, fileNodeId2, Buffer.from('new content'));

    expect(result.success).toBe(true);
  });

  it('(c) no collaborationSessionRepo → write always proceeds (backwards-compatible)', async () => {
    const repos = await buildRepos(false);
    const useCase = new SaveDocumentContentUseCase(
      repos.projectMemberRepo,
      repos.fileNodeRepo,
      repos.documentRepo,
      repos.fileStore,
      new InMemoryAuditLogRepository(),
    );

    const result = await useCase.execute(actorId2, projectId2, fileNodeId2, Buffer.from('no repo'));

    expect(result.success).toBe(true);
  });
});

describe('SaveDocumentContentUseCase — the collaborative document follows the save', () => {
  const actorId3 = UserId.create('550e8400-e29b-41d4-a716-446655440001');
  const projectId3 = ProjectId.create('770e8400-e29b-41d4-a716-446655440003');
  const rootFolderId3 = FileNodeId.create('880e8400-e29b-41d4-a716-446655440004');
  const fileNodeId3 = FileNodeId.create('aa0e8400-e29b-41d4-a716-446655440006');
  const documentId3 = DocumentId.create('bb0e8400-e29b-41d4-a716-446655440007');
  const contentId3 = ContentId.create('cc0e8400-e29b-41d4-a716-446655440008');
  const yjsStateId3 = YjsStateId.create('dd0e8400-e29b-41d4-a716-446655440009');
  const filePath3 = FilePath.create('/chapter.adoc');
  const FIRST_DRAFT = '= Chapter\n\nThe first draft.\n';

  async function world() {
    const projectMemberRepo = new InMemoryProjectMemberRepository();
    const fileNodeRepo = new InMemoryFileNodeRepository();
    const documentRepo = new InMemoryDocumentRepository(fileNodeRepo);
    const fileStore = new InMemoryProjectFileStore();
    const sessions = new InMemoryCollaborationSessionRepository();
    const auditLog = new InMemoryAuditLogRepository();
    const live = new InMemoryCollaborativeContentWriter();
    const warnings: string[] = [];
    await fileNodeRepo.save(new FileNode(rootFolderId3, projectId3, null, 'root', FileNodeType.create('folder'), FilePath.create('/')));
    await fileNodeRepo.save(new FileNode(fileNodeId3, projectId3, rootFolderId3, 'chapter.adoc', FileNodeType.create('file'), filePath3));
    await documentRepo.save(new Document(documentId3, fileNodeId3, contentId3, yjsStateId3, MimeType.create('text/asciidoc')));
    await fileStore.write(projectId3, filePath3, Buffer.from(FIRST_DRAFT));
    await projectMemberRepo.addMember(new ProjectMember(projectId3, actorId3, Role.create('editor')));
    const useCase = new SaveDocumentContentUseCase(projectMemberRepo, fileNodeRepo, documentRepo, fileStore, auditLog, sessions, live, {
      warn: (message) => warnings.push(message),
    });
    const inFile = async () => {
      const bytes = await fileStore.read(projectId3, filePath3);
      return bytes?.toString();
    };
    const contentVersion = async () => {
      const document = await documentRepo.findByFileNodeId(fileNodeId3);
      return document?.contentId.value;
    };
    return { useCase, fileStore, sessions, live, warnings, auditLog, inFile, contentVersion };
  }

  it('has the collaboration server put the saved text into the document and write the file, which a room an agent opened after the session check holds', async () => {
    const { useCase, live, inFile } = await world();
    // No browser is in the room, so the session check passes; an agent's read loaded the room meanwhile.
    live.typeAtEnd(projectId3, yjsStateId3, FIRST_DRAFT, '');

    const result = await useCase.execute(actorId3, projectId3, fileNodeId3, Buffer.from('= Chapter\n\nWhat the person saved.\n'));

    expect(result.success).toBe(true);
    expect(live.contentFor(projectId3, yjsStateId3)).toBe('= Chapter\n\nWhat the person saved.\n');
    expect(live.savedFileFor(projectId3, yjsStateId3)).toBe('= Chapter\n\nWhat the person saved.\n');
    // The file is the collaboration server's to write, in order with the room's own write-backs.
    expect(await inFile()).toBe(FIRST_DRAFT);
  });

  it('gives the collaborative document the text with the file\'s line endings, as stored', async () => {
    const { useCase, fileStore, live } = await world();
    await fileStore.write(projectId3, filePath3, Buffer.from('= Chapter\r\n\r\nThe first draft.\r\n'));

    await useCase.execute(actorId3, projectId3, fileNodeId3, Buffer.from('= Chapter\n\nSaved.\n'));

    expect(live.savedFileFor(projectId3, yjsStateId3)).toBe('= Chapter\r\n\r\nSaved.\r\n');
  });

  it('tries again when the collaboration server does not take the save, and saves once it does', async () => {
    const { useCase, live, contentVersion } = await world();
    live.failNextSaves(2);

    const result = await useCase.execute(actorId3, projectId3, fileNodeId3, Buffer.from('= Chapter\n\nSaved.\n'));

    expect(result.success).toBe(true);
    expect(live.saveAttempts).toBe(3);
    expect(live.savedFileFor(projectId3, yjsStateId3)).toBe('= Chapter\n\nSaved.\n');
    expect(await contentVersion()).not.toBe(contentId3.value);
  });

  it('refuses the save when the collaboration server cannot take it after three tries, and changes nothing', async () => {
    const { useCase, live, warnings, auditLog, inFile, contentVersion } = await world();
    live.failNextSaves(3);

    const result = await useCase.execute(actorId3, projectId3, fileNodeId3, Buffer.from('= Chapter\n\nSaved.\n'));

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(CollaborativeDocumentUnavailableError);
    expect(live.saveAttempts).toBe(3);
    // A room may be live that never took the text: the file stays as it was, so it never drifts from it.
    expect(await inFile()).toBe(FIRST_DRAFT);
    expect(live.savedFileFor(projectId3, yjsStateId3)).toBeUndefined();
    expect(await contentVersion()).toBe(contentId3.value);
    const recorded = await auditLog.findAll();
    expect(recorded.filter((entry) => entry.action === 'file.saved')).toEqual([]);
    expect(warnings).toEqual([expect.stringContaining('collaboration server')]);
  });

  it('confirms a save whose answer was lost by offering it again, and records it once confirmed', async () => {
    const { useCase, live, auditLog, contentVersion } = await world();
    live.loseNextSaves(1);

    const result = await useCase.execute(actorId3, projectId3, fileNodeId3, Buffer.from('= Chapter\n\nSaved.\n'));

    expect(result.success).toBe(true);
    expect(live.saveAttempts).toBe(2);
    expect(live.savedFileFor(projectId3, yjsStateId3)).toBe('= Chapter\n\nSaved.\n');
    expect(await contentVersion()).not.toBe(contentId3.value);
    const recorded = await auditLog.findAll();
    expect(recorded.filter((entry) => entry.action === 'file.saved')).toHaveLength(1);
  });

  it('never says nothing was saved when the collaboration server may have taken it but no answer came back', async () => {
    const { useCase, live, warnings } = await world();
    live.loseNextSaves(3);

    const result = await useCase.execute(actorId3, projectId3, fileNodeId3, Buffer.from('= Chapter\n\nSaved.\n'));

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ApplyOutcomeUnknownError);
    expect(live.savedFileFor(projectId3, yjsStateId3)).toBe('= Chapter\n\nSaved.\n');
    expect(warnings).toEqual([expect.stringContaining('may have')]);
  });

  it('leaves the collaborative document alone when a browser is in the room and the save is refused', async () => {
    const { useCase, sessions, live } = await world();
    await sessions.open(projectId3, documentId3);

    const result = await useCase.execute(actorId3, projectId3, fileNodeId3, Buffer.from('= Chapter\n\nSaved.\n'));

    expect(result.success).toBe(false);
    expect(live.contentFor(projectId3, yjsStateId3)).toBeUndefined();
    expect(live.saveAttempts).toBe(0);
  });

  it('writes bytes that are not text into the file itself, never decoding them into the collaborative document', async () => {
    const { useCase, fileStore, live } = await world();

    const result = await useCase.execute(actorId3, projectId3, fileNodeId3, Buffer.from([0x00, 0xFF, 0xFE, 0x00]));

    expect(result.success).toBe(true);
    expect(live.contentFor(projectId3, yjsStateId3)).toBeUndefined();
    expect(live.saveAttempts).toBe(0);
    expect(await fileStore.read(projectId3, filePath3)).toEqual(Buffer.from([0x00, 0xFF, 0xFE, 0x00]));
  });
});

/** Documents whose content id can no longer be stored, as when the database goes down mid-save. */
class DocumentRepositoryThatStopsStoring extends InMemoryDocumentRepository {
  /** When set, storing a document fails. */
  failing = false;

  /** Stores the document unless storing is failing. */
  override async save(document: Document): Promise<void> {
    if (this.failing) throw new Error('The database is down');
    await super.save(document);
  }
}

describe('SaveDocumentContentUseCase — a save made against the text the editor loaded', () => {
  const actorId5 = UserId.create('550e8400-e29b-41d4-a716-446655440031');
  const projectId5 = ProjectId.create('770e8400-e29b-41d4-a716-446655440033');
  const rootFolderId5 = FileNodeId.create('880e8400-e29b-41d4-a716-446655440034');
  const fileNodeId5 = FileNodeId.create('aa0e8400-e29b-41d4-a716-446655440036');
  const contentId5 = ContentId.create('cc0e8400-e29b-41d4-a716-446655440038');
  const yjsStateId5 = YjsStateId.create('dd0e8400-e29b-41d4-a716-446655440039');
  const filePath5 = FilePath.create('/chapter.adoc');
  const LOADED = '= Chapter\n\nThe first draft.\n';
  const AGENT_EDITED = '= Chapter\n\nThe first draft, which an agent improved.\n';
  const SAVED = '= Chapter\n\nWhat the person typed.\n';

  async function world(options: { collaborative: boolean }) {
    const projectMemberRepo = new InMemoryProjectMemberRepository();
    const fileNodeRepo = new InMemoryFileNodeRepository();
    const documentRepo = new DocumentRepositoryThatStopsStoring(fileNodeRepo);
    const fileStore = new InMemoryProjectFileStore();
    const auditLog = new InMemoryAuditLogRepository();
    const live = new InMemoryCollaborativeContentWriter();
    await fileNodeRepo.save(new FileNode(rootFolderId5, projectId5, null, 'root', FileNodeType.create('folder'), FilePath.create('/')));
    await fileNodeRepo.save(new FileNode(fileNodeId5, projectId5, rootFolderId5, 'chapter.adoc', FileNodeType.create('file'), filePath5));
    await documentRepo.save(new Document(DocumentId.create('bb0e8400-e29b-41d4-a716-446655440037'), fileNodeId5, contentId5, yjsStateId5, MimeType.create('text/asciidoc')));
    await fileStore.write(projectId5, filePath5, Buffer.from(LOADED));
    await projectMemberRepo.addMember(new ProjectMember(projectId5, actorId5, Role.create('editor')));
    const useCaseWith = (saver: CollaborativeContentSaver) =>
      new SaveDocumentContentUseCase(projectMemberRepo, fileNodeRepo, documentRepo, fileStore, auditLog, new InMemoryCollaborationSessionRepository(), saver);
    const useCase = options.collaborative
      ? useCaseWith(live)
      : new SaveDocumentContentUseCase(projectMemberRepo, fileNodeRepo, documentRepo, fileStore, auditLog);
    const inFile = async () => {
      const bytes = await fileStore.read(projectId5, filePath5);
      return bytes?.toString();
    };
    const contentVersion = async () => {
      const document = await documentRepo.findByFileNodeId(fileNodeId5);
      return document?.contentId.value;
    };
    const savesRecorded = async () => {
      const entries = await auditLog.findAll();
      return entries.filter((entry) => entry.action === 'file.saved').length;
    };
    return { useCase, useCaseWith, fileNodeRepo, documentRepo, fileStore, live, inFile, contentVersion, savesRecorded };
  }

  it('is refused with the version the live text is at, and changes nothing, when an agent changed the text since', async () => {
    const { useCase, live, inFile, contentVersion, savesRecorded } = await world({ collaborative: true });
    // An agent's edit, made through the collaboration server, that the editor never saw.
    live.typeAtEnd(projectId5, yjsStateId5, AGENT_EDITED, '');

    const result = await useCase.execute(actorId5, projectId5, fileNodeId5, Buffer.from(SAVED), undefined, textVersion(LOADED));

    expect(result).toEqual({ success: false, error: new TextChangedError(textVersion(AGENT_EDITED)) });
    if (!result.success && result.error instanceof TextChangedError) expect(result.error.currentVersion).toBe(textVersion(AGENT_EDITED));
    expect(live.contentFor(projectId5, yjsStateId5)).toBe(AGENT_EDITED);
    expect(live.savedFileFor(projectId5, yjsStateId5)).toBeUndefined();
    expect(live.saveAttempts).toBe(1);
    expect(await inFile()).toBe(LOADED);
    expect(await contentVersion()).toBe(contentId5.value);
    expect(await savesRecorded()).toBe(0);
  });

  it('is saved, and answers the version of the saved text, when nobody changed the text since it was loaded', async () => {
    const { useCase, live, savesRecorded } = await world({ collaborative: true });
    live.typeAtEnd(projectId5, yjsStateId5, LOADED, '');

    const result = await useCase.execute(actorId5, projectId5, fileNodeId5, Buffer.from(SAVED), undefined, textVersion(LOADED));

    expect(result).toEqual({ success: true, value: { contentId: expect.any(String), version: textVersion(SAVED) } });
    expect(live.savedFileFor(projectId5, yjsStateId5)).toBe(SAVED);
    expect(await savesRecorded()).toBe(1);
  });

  it('reads the loaded version whatever line breaks the file has', async () => {
    const { useCase, live } = await world({ collaborative: true });
    live.typeAtEnd(projectId5, yjsStateId5, LOADED, '');

    const result = await useCase.execute(actorId5, projectId5, fileNodeId5, Buffer.from(SAVED), undefined, textVersion(LOADED.replaceAll('\n', '\r\n')));

    expect(result.success).toBe(true);
  });

  it('confirms a save whose answer was lost, though the text it was loaded from is gone by then', async () => {
    const { useCase, live } = await world({ collaborative: true });
    live.typeAtEnd(projectId5, yjsStateId5, LOADED, '');
    live.loseNextSaves(1);

    const result = await useCase.execute(actorId5, projectId5, fileNodeId5, Buffer.from(SAVED), undefined, textVersion(LOADED));

    expect(result.success).toBe(true);
    expect(live.saveAttempts).toBe(2);
    expect(live.contentFor(projectId5, yjsStateId5)).toBe(SAVED);
  });

  it('says the outcome is unknown, never that nothing was saved, when a try whose answer was lost is followed by a text that moved on', async () => {
    const { live, useCaseWith } = await world({ collaborative: true });
    live.typeAtEnd(projectId5, yjsStateId5, LOADED, '');
    live.loseNextSaves(1);
    // The first try lands with its answer lost; an agent then edits the saved text before the next try.
    const saver: CollaborativeContentSaver = {
      saveContent: async (...arguments_) => {
        const taken = await live.saveContent(...arguments_);
        if (!taken.success) live.typeAtEnd(projectId5, yjsStateId5, SAVED, 'An agent added this.\n');
        return taken;
      },
    };

    const result = await useCaseWith(saver).execute(actorId5, projectId5, fileNodeId5, Buffer.from(SAVED), undefined, textVersion(LOADED));

    expect(result).toEqual({ success: false, error: new ApplyOutcomeUnknownError() });
    expect(live.saveAttempts).toBe(2);
  });

  it('is refused, the file kept, where the file is written directly and changed since it was loaded', async () => {
    const { useCase, fileStore, inFile, contentVersion, savesRecorded } = await world({ collaborative: false });
    await fileStore.write(projectId5, filePath5, Buffer.from(AGENT_EDITED));

    const result = await useCase.execute(actorId5, projectId5, fileNodeId5, Buffer.from(SAVED), undefined, textVersion(LOADED));

    expect(result).toEqual({ success: false, error: new TextChangedError(textVersion(AGENT_EDITED)) });
    expect(await inFile()).toBe(AGENT_EDITED);
    expect(await contentVersion()).toBe(contentId5.value);
    expect(await savesRecorded()).toBe(0);
  });

  it('is written where the file is written directly and unchanged since it was loaded', async () => {
    const { useCase, inFile } = await world({ collaborative: false });

    const result = await useCase.execute(actorId5, projectId5, fileNodeId5, Buffer.from(SAVED), undefined, textVersion(LOADED));

    expect(result.success).toBe(true);
    expect(await inFile()).toBe(SAVED);
  });

  it('lets exactly one of two saves made against the same version land where the file is written directly, refusing the other as changed', async () => {
    const { useCase, inFile, savesRecorded } = await world({ collaborative: false });
    const OTHER = '= Chapter\n\nWhat a second tab typed.\n';

    const results = await Promise.all(
      [SAVED, OTHER].map((text) => useCase.execute(actorId5, projectId5, fileNodeId5, Buffer.from(text), undefined, textVersion(LOADED))),
    );

    expect(results.filter((result) => result.success)).toHaveLength(1);
    const landed = await inFile();
    expect([SAVED, OTHER]).toContain(landed);
    expect(results.filter((result) => !result.success)).toEqual([
      { success: false, error: new TextChangedError(textVersion(landed ?? '')) },
    ]);
    expect(await savesRecorded()).toBe(1);
  });

  it('says the outcome is unknown, never that it failed, when the collaboration server took the text and its content id cannot be stored', async () => {
    const { useCase, documentRepo, live } = await world({ collaborative: true });
    live.typeAtEnd(projectId5, yjsStateId5, LOADED, '');
    documentRepo.failing = true;

    const result = await useCase.execute(actorId5, projectId5, fileNodeId5, Buffer.from(SAVED), undefined, textVersion(LOADED));

    expect(result).toEqual({ success: false, error: new ApplyOutcomeUnknownError() });
    expect(live.contentFor(projectId5, yjsStateId5)).toBe(SAVED);
  });

  it('says the outcome is unknown, never that it failed, when the file was written directly and its content id cannot be stored', async () => {
    const { useCase, documentRepo, inFile } = await world({ collaborative: false });
    documentRepo.failing = true;

    const result = await useCase.execute(actorId5, projectId5, fileNodeId5, Buffer.from(SAVED));

    expect(result).toEqual({ success: false, error: new ApplyOutcomeUnknownError() });
    expect(await inFile()).toBe(SAVED);
  });

  it('answers both of two identical saves from the same version with the content id stored, recording the save once', async () => {
    const { useCase, contentVersion, savesRecorded } = await world({ collaborative: false });

    const results = await Promise.all(
      [SAVED, SAVED].map((text) => useCase.execute(actorId5, projectId5, fileNodeId5, Buffer.from(text), undefined, textVersion(LOADED))),
    );

    const stored = await contentVersion();
    expect(results).toEqual([
      { success: true, value: { contentId: stored, version: textVersion(SAVED) } },
      { success: true, value: { contentId: stored, version: textVersion(SAVED) } },
    ]);
    expect(await savesRecorded()).toBe(1);
  });

  it('refuses the later of two saves as changed, not as gone, when the file was renamed between them', async () => {
    const { useCase, fileNodeRepo, documentRepo, fileStore } = await world({ collaborative: false });
    documentRepo.replaceIfContentId = async () => {
      const renamed = FilePath.create('/renamed.adoc');
      await fileStore.move(projectId5, filePath5, renamed);
      await fileStore.write(projectId5, renamed, Buffer.from(AGENT_EDITED));
      await fileNodeRepo.save(new FileNode(fileNodeId5, projectId5, rootFolderId5, 'renamed.adoc', FileNodeType.create('file'), renamed));
      return false;
    };

    const result = await useCase.execute(actorId5, projectId5, fileNodeId5, Buffer.from(SAVED), undefined, textVersion(LOADED));

    expect(result).toEqual({ success: false, error: new TextChangedError(textVersion(AGENT_EDITED)) });
  });

  it('is refused against the text at the new path when a rename came between looking the file up and reading it', async () => {
    const { useCase, fileNodeRepo, documentRepo, fileStore } = await world({ collaborative: false });
    const renamed = FilePath.create('/renamed.adoc');
    await fileStore.write(projectId5, filePath5, Buffer.from(AGENT_EDITED));
    const findDocument = documentRepo.findByFileNodeId.bind(documentRepo);
    documentRepo.findByFileNodeId = async (id) => {
      await fileStore.move(projectId5, filePath5, renamed);
      await fileNodeRepo.save(new FileNode(fileNodeId5, projectId5, rootFolderId5, 'renamed.adoc', FileNodeType.create('file'), renamed));
      return findDocument(id);
    };

    const result = await useCase.execute(actorId5, projectId5, fileNodeId5, Buffer.from(SAVED), undefined, textVersion(LOADED));

    expect(result).toEqual({ success: false, error: new TextChangedError(textVersion(AGENT_EDITED)) });
    expect(String(await fileStore.read(projectId5, renamed))).toBe(AGENT_EDITED);
  });

  it('fails with the reason, never saying the file is gone, when a rename keeps it from being written', async () => {
    const { useCase, fileNodeRepo, inFile } = await world({ collaborative: false });
    const inPlace = fileNodeRepo.whileInPlace.bind(fileNodeRepo);
    let isRead = false;
    fileNodeRepo.whileInPlace = async (id, work) => {
      if (isRead) throw new Error('a rename took too long');
      isRead = true;
      return inPlace(id, work);
    };

    await expect(useCase.execute(actorId5, projectId5, fileNodeId5, Buffer.from(SAVED))).rejects.toThrow('a rename took too long');
    expect(await inFile()).toBe(LOADED);
  });

  it('says the outcome is unknown when the file was written and the database did not confirm it', async () => {
    const { useCase, fileNodeRepo, inFile } = await world({ collaborative: false });
    fileNodeRepo.whileInPlace = async (_id, work) => {
      const value = await work(filePath5);
      if ((await inFile()) === SAVED) throw new Error('connection lost');
      return { value };
    };

    const result = await useCase.execute(actorId5, projectId5, fileNodeId5, Buffer.from(SAVED));

    expect(result).toEqual({ success: false, error: new ApplyOutcomeUnknownError() });
    expect(await inFile()).toBe(SAVED);
  });

  it('replaces the text as before when the save names no version', async () => {
    const { useCase, live } = await world({ collaborative: true });
    live.typeAtEnd(projectId5, yjsStateId5, AGENT_EDITED, '');

    const result = await useCase.execute(actorId5, projectId5, fileNodeId5, Buffer.from(SAVED));

    expect(result.success).toBe(true);
    expect(live.contentFor(projectId5, yjsStateId5)).toBe(SAVED);
  });
});

describe('SaveDocumentContentUseCase — who may save, and the record of it', () => {
  const ownerId = UserId.create('550e8400-e29b-41d4-a716-446655440021');
  const editorId = UserId.create('550e8400-e29b-41d4-a716-446655440022');
  const viewerId = UserId.create('550e8400-e29b-41d4-a716-446655440023');
  const projectId4 = ProjectId.create('770e8400-e29b-41d4-a716-446655440024');
  const rootFolderId4 = FileNodeId.create('880e8400-e29b-41d4-a716-446655440025');
  const fileNodeId4 = FileNodeId.create('aa0e8400-e29b-41d4-a716-446655440026');
  const filePath4 = FilePath.create('/book/chapter.adoc');

  async function world(sessions?: InMemoryCollaborationSessionRepository) {
    const projectMemberRepo = new InMemoryProjectMemberRepository();
    const fileNodeRepo = new InMemoryFileNodeRepository();
    const documentRepo = new InMemoryDocumentRepository(fileNodeRepo);
    const fileStore = new InMemoryProjectFileStore();
    const auditLog = new InMemoryAuditLogRepository();
    await fileNodeRepo.save(new FileNode(rootFolderId4, projectId4, null, 'root', FileNodeType.create('folder'), FilePath.create('/')));
    await fileNodeRepo.save(new FileNode(fileNodeId4, projectId4, rootFolderId4, 'chapter.adoc', FileNodeType.create('file'), filePath4));
    await documentRepo.save(
      new Document(
        DocumentId.create('bb0e8400-e29b-41d4-a716-446655440027'),
        fileNodeId4,
        ContentId.create('cc0e8400-e29b-41d4-a716-446655440028'),
        YjsStateId.create('dd0e8400-e29b-41d4-a716-446655440029'),
        MimeType.create('text/asciidoc'),
      ),
    );
    await fileStore.write(projectId4, filePath4, Buffer.from('= Chapter\n'));
    await projectMemberRepo.addMember(new ProjectMember(projectId4, ownerId, Role.create('owner')));
    await projectMemberRepo.addMember(new ProjectMember(projectId4, editorId, Role.create('editor')));
    await projectMemberRepo.addMember(new ProjectMember(projectId4, viewerId, Role.create('viewer')));
    const useCase = new SaveDocumentContentUseCase(projectMemberRepo, fileNodeRepo, documentRepo, fileStore, auditLog, sessions);
    return { useCase, fileStore, documentRepo, auditLog };
  }

  it('refuses a viewer, leaves the file and its content version as they were, and records the refusal', async () => {
    const { useCase, fileStore, documentRepo, auditLog } = await world();

    const result = await useCase.execute(viewerId, projectId4, fileNodeId4, Buffer.from('= Overwritten\n'));

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(PermissionDeniedError);
    const inFile = await fileStore.read(projectId4, filePath4);
    const document = await documentRepo.findByFileNodeId(fileNodeId4);
    expect(inFile?.toString()).toBe('= Chapter\n');
    expect(document?.contentId.value).toBe('cc0e8400-e29b-41d4-a716-446655440028');
    const entries = await auditLog.findAll();
    expect(entries.map((entry) => [entry.action, entry.userId?.value, entry.metadata.reason])).toEqual([
      ['authz.denied', viewerId.value, 'insufficient_role'],
    ]);
  });

  it.each([
    ['an owner', ownerId],
    ['an editor', editorId],
  ])('lets %s save', async (_who, actorId) => {
    const { useCase, fileStore } = await world();

    const result = await useCase.execute(actorId, projectId4, fileNodeId4, Buffer.from('= Saved\n'));

    const inFile = await fileStore.read(projectId4, filePath4);
    expect(result.success).toBe(true);
    expect(inFile?.toString()).toBe('= Saved\n');
  });

  it('records the save: who, which file, its path, its size and where the request came from', async () => {
    const { useCase, auditLog } = await world();

    const result = await useCase.execute(editorId, projectId4, fileNodeId4, Buffer.from('= Saved\n'), { ipAddress: '203.0.113.9' });

    expect(result.success).toBe(true);
    const [entry, ...others] = await auditLog.findAll();
    expect(others).toEqual([]);
    expect(entry?.action).toBe('file.saved');
    expect(entry?.userId?.value).toBe(editorId.value);
    expect(entry?.projectId?.value).toBe(projectId4.value);
    expect(entry?.resourceType).toBe('FileNode');
    expect(entry?.resourceId).toBe(fileNodeId4.value);
    expect(entry?.metadata).toEqual(expect.objectContaining({ path: '/book/chapter.adoc', sizeBytes: 8, origin: { ipAddress: '203.0.113.9', userAgent: undefined } }));
  });

  it('records no save when a browser in the room refuses it', async () => {
    const sessions = new InMemoryCollaborationSessionRepository();
    await sessions.open(projectId4, DocumentId.create('bb0e8400-e29b-41d4-a716-446655440027'));
    const { useCase, auditLog } = await world(sessions);

    const result = await useCase.execute(editorId, projectId4, fileNodeId4, Buffer.from('= Saved\n'));

    expect(result.success).toBe(false);
    expect(await auditLog.findAll()).toEqual([]);
  });
});
