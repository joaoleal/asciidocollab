import { BinaryVersionMismatchError } from '../../../src/errors/content/binary-version-mismatch';
import { createHash } from 'node:crypto';
import { UploadAssetUseCase } from '../../../src/use-cases/content/upload-asset';
import { InMemoryProjectMemberRepository } from '../../ports/project/in-memory-project-member.repository';
import { InMemoryFileNodeRepository } from '../../ports/file-tree/in-memory-file-node.repository';
import { InMemoryAssetRepository } from '../../ports/file-tree/in-memory-asset.repository';
import { InMemoryDocumentRepository } from '../../ports/file-tree/in-memory-document.repository';
import { InMemoryProjectFileStore } from '../../ports/storage/in-memory-project-file-store';
import { InMemorySystemSettingRepository } from '../../ports/admin/in-memory-system-setting.repository';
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
import { MimeType } from '../../../src/value-objects/files/mime-type';
import { PermissionDeniedError } from '../../../src/errors/common/permission-denied';
import { FileNodeNotFoundError } from '../../../src/errors/file-tree/file-node-not-found';
import { FileConflictError } from '../../../src/errors/file-tree/file-conflict';
import { ValidationError } from '../../../src/errors/common/validation-error';
import { UnsupportedFileNameError } from '../../../src/errors/file-tree/unsupported-file-name';
import { SETTING_MAX_UPLOAD_SIZE_BYTES } from '../../../src/constants';
import { UnsupportedMediaTypeError } from '../../../src/errors/content/unsupported-media-type';
import { UploadTooLargeError } from '../../../src/errors/content/upload-too-large';
import { Asset } from '../../../src/entities/asset';
import { Document } from '../../../src/entities/document';
import { DocumentId } from '../../../src/value-objects/ids/document-id';
import { ContentId } from '../../../src/value-objects/ids/content-id';
import { YjsStateId } from '../../../src/value-objects/ids/yjs-state-id';
import { FakeMediaTypeSniffer } from '../../ports/content/fake-media-type-sniffer';
import { FakeSvgValidator } from '../../ports/content/fake-svg-validator';

const DEFAULT_MAX = 20_971_520;

describe('UploadAssetUseCase', () => {
  let projectRepo: InMemoryProjectRepository;
  let projectMemberRepo: InMemoryProjectMemberRepository;
  let fileNodeRepo: InMemoryFileNodeRepository;
  let assetRepo: InMemoryAssetRepository;
  let documentRepo: InMemoryDocumentRepository;
  let fileStore: InMemoryProjectFileStore;
  let systemSettingRepo: InMemorySystemSettingRepository;
  let auditLogRepo: InMemoryAuditLogRepository;
  let useCase: UploadAssetUseCase;
  let sniffer: FakeMediaTypeSniffer;
  let svgValidator: FakeSvgValidator;
  let checks: { sniffer: FakeMediaTypeSniffer; svgValidator: FakeSvgValidator };

  const actorId = UserId.create('550e8400-e29b-41d4-a716-446655440001');
  const nonMemberId = UserId.create('550e8400-e29b-41d4-a716-446655440009');
  const projectId = ProjectId.create('770e8400-e29b-41d4-a716-446655440003');
  const rootFolderId = FileNodeId.create('880e8400-e29b-41d4-a716-446655440004');
  const smallBytes = Buffer.alloc(100, 0x42);

  beforeEach(async () => {
    projectRepo = new InMemoryProjectRepository();
    projectMemberRepo = new InMemoryProjectMemberRepository();
    fileNodeRepo = new InMemoryFileNodeRepository();
    assetRepo = new InMemoryAssetRepository(fileNodeRepo);
    documentRepo = new InMemoryDocumentRepository();
    fileStore = new InMemoryProjectFileStore();
    systemSettingRepo = new InMemorySystemSettingRepository();
    auditLogRepo = new InMemoryAuditLogRepository();
    sniffer = new FakeMediaTypeSniffer();
    svgValidator = new FakeSvgValidator();
    checks = { sniffer, svgValidator };

    useCase = new UploadAssetUseCase(projectMemberRepo, fileNodeRepo, assetRepo, documentRepo, fileStore, systemSettingRepo, DEFAULT_MAX, auditLogRepo, checks);

    const project = new Project(projectId, ProjectName.create('Test'), null, [], rootFolderId);
    await projectRepo.save(project);

    const rootFolder = new FileNode(rootFolderId, projectId, null, 'Test', FileNodeType.create('folder'), FilePath.create('/'));
    await fileNodeRepo.save(rootFolder);

    const member = new ProjectMember(projectId, actorId, Role.create('editor'));
    await projectMemberRepo.addMember(member);
  });

  it('reports why the file could not be recorded also when its bytes can not be removed', async () => {
    const logger = { warn: jest.fn() };
    fileNodeRepo.save = async () => { throw new Error('the database is away'); };
    fileStore.remove = async () => { throw new Error('read-only file system'); };
    const uploading = new UploadAssetUseCase(projectMemberRepo, fileNodeRepo, assetRepo, documentRepo, fileStore, systemSettingRepo, DEFAULT_MAX, auditLogRepo, checks, logger);

    await expect(uploading.execute(actorId, projectId, rootFolderId, 'photo.png', MimeType.create('image/png'), smallBytes)).rejects.toThrow('the database is away');

    expect(logger.warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ path: '/photo.png', error: 'read-only file system' }));
  });

  it('creates FileNode + Image for any MIME type (image)', async () => {
    const result = await useCase.execute(actorId, projectId, rootFolderId, 'photo.png', MimeType.create('image/png'), smallBytes);
    expect(result.success).toBe(true);
  });

  it('stores the digest of the uploaded bytes with the asset', async () => {
    const result = await useCase.execute(actorId, projectId, rootFolderId, 'photo.png', MimeType.create('image/png'), smallBytes);
    if (!result.success) throw result.error;
    const asset = await assetRepo.findById(result.value.fileNodeId);
    expect(asset?.sha256).toBe(createHash('sha256').update(smallBytes).digest('hex'));
  });

  it('creates FileNode + Image for CSV', async () => {
    const result = await useCase.execute(actorId, projectId, rootFolderId, 'data.csv', MimeType.create('text/csv'), smallBytes);
    expect(result.success).toBe(true);
  });

  it('creates FileNode + Image for PDF', async () => {
    const result = await useCase.execute(actorId, projectId, rootFolderId, 'doc.pdf', MimeType.create('application/pdf'), smallBytes);
    expect(result.success).toBe(true);
  });

  it('rejects bytes over the DB-configured limit, saying only that the file is too large', async () => {
    await systemSettingRepo.set(SETTING_MAX_UPLOAD_SIZE_BYTES, '50');
    const tooBig = Buffer.alloc(100, 0x00);
    const result = await useCase.execute(actorId, projectId, rootFolderId, 'big.png', MimeType.create('image/png'), tooBig);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(UploadTooLargeError);
      expect(result.error.message).not.toContain('50');
    }
  });

  it('rejects bytes over defaultMaxUploadSizeBytes when no DB setting', async () => {
    const smallMax = new UploadAssetUseCase(projectMemberRepo, fileNodeRepo, assetRepo, documentRepo, fileStore, systemSettingRepo, 50, auditLogRepo, checks);
    const tooBig = Buffer.alloc(100, 0x00);
    const result = await smallMax.execute(actorId, projectId, rootFolderId, 'big.png', MimeType.create('image/png'), tooBig);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(UploadTooLargeError);
    }
  });

  it('admin-set limit overrides the default', async () => {
    await systemSettingRepo.set(SETTING_MAX_UPLOAD_SIZE_BYTES, '200');
    const smallDefault = new UploadAssetUseCase(projectMemberRepo, fileNodeRepo, assetRepo, documentRepo, fileStore, systemSettingRepo, 50, auditLogRepo, checks);
    const medBytes = Buffer.alloc(150, 0x00);
    const result = await smallDefault.execute(actorId, projectId, rootFolderId, 'med.png', MimeType.create('image/png'), medBytes);
    expect(result.success).toBe(true);
  });

  it('rejects non-member with PermissionDeniedError', async () => {
    const result = await useCase.execute(nonMemberId, projectId, rootFolderId, 'x.png', MimeType.create('image/png'), smallBytes);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(PermissionDeniedError);
    }
  });

  it('rejects a viewer with PermissionDeniedError', async () => {
    const viewerId = UserId.create('550e8400-e29b-41d4-a716-44665544000a');
    await projectMemberRepo.addMember(new ProjectMember(projectId, viewerId, Role.create('viewer')));
    const result = await useCase.execute(viewerId, projectId, rootFolderId, 'x.png', MimeType.create('image/png'), smallBytes);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(PermissionDeniedError);
    }
  });

  it('rejects conflict with FileConflictError', async () => {
    await useCase.execute(actorId, projectId, rootFolderId, 'same.png', MimeType.create('image/png'), smallBytes);
    const result = await useCase.execute(actorId, projectId, rootFolderId, 'same.png', MimeType.create('image/png'), smallBytes);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(FileConflictError);
    }
  });

  it.each(['Übersicht.png', 'logo@2x.png', 'diagram (1).png', '50%.png', 'a#b.png', 'a?b.png', 'a%20b.png'])(
    'uploads a file named %s, as a repository may also bring in',
    async (name) => {
      const result = await useCase.execute(actorId, projectId, rootFolderId, name, MimeType.create('image/png'), smallBytes);
      expect(result.success).toBe(true);
      if (result.success) expect(result.value.storagePath).toBe(`/${name}`);
      expect(await fileStore.read(projectId, FilePath.create(`/${name}`))).toEqual(smallBytes);
    },
  );

  it.each(['CON.png', 'a\u0007b.png', 'cod\u202Egnp.png', ' padded.png', String.raw`a\b.png`])(
    'refuses to upload a file named %j, the same as creating one, and stores nothing',
    async (name) => {
      const result = await useCase.execute(actorId, projectId, rootFolderId, name, MimeType.create('image/png'), smallBytes);
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBeInstanceOf(UnsupportedFileNameError);
      expect(await fileNodeRepo.findByProjectId(projectId)).toHaveLength(1);
    },
  );

  it('MIME type is stored as-is without restriction', async () => {
    const result = await useCase.execute(actorId, projectId, rootFolderId, 'data.xyz', MimeType.create('application/octet-stream'), smallBytes);
    expect(result.success).toBe(true);
  });

  it('refuses binary content declared as text/html, which would be kept and served as an asset', async () => {
    const binary = Buffer.from([0x3C, 0x68, 0x00, 0x01]);
    const result = await useCase.execute(actorId, projectId, rootFolderId, 'evil.bin', MimeType.create('text/html'), binary);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(UnsupportedMediaTypeError);
    }
  });

  it('refuses binary content declared as text/javascript', async () => {
    const binary = Buffer.from([0x00, 0x61]);
    const result = await useCase.execute(actorId, projectId, rootFolderId, 'evil.bin', MimeType.create('text/javascript'), binary);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(UnsupportedMediaTypeError);
    }
  });

  it('stores HTML text as a plain-text document, never as an asset served as a page', async () => {
    const result = await useCase.execute(
      actorId,
      projectId,
      rootFolderId,
      'evil.html',
      MimeType.create('text/html'),
      Buffer.from('<script>alert(1)</script>\n'),
    );
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(await assetRepo.findById(result.value.fileNodeId)).toBeNull();
    const document = await documentRepo.findByFileNodeId(result.value.fileNodeId);
    expect(document?.mimeType.value).toBe('text/plain');
  });

  it.each([
    ['.gitignore', 'application/octet-stream', 'node_modules/\n'],
    ['README.md', 'text/markdown', '# Read me\n'],
    ['package.json', 'application/json', '{ "name": "x" }\n'],
  ])('records an uploaded %s as an editable document whatever type the browser gave it', async (name, type, content) => {
    const result = await useCase.execute(actorId, projectId, rootFolderId, name, MimeType.create(type), Buffer.from(content));
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(await documentRepo.findByFileNodeId(result.value.fileNodeId)).not.toBeNull();
    expect(await assetRepo.findById(result.value.fileNodeId)).toBeNull();
  });

  it.each([
    ['photo.png', 'image/png', Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00])],
    ['manual.pdf', 'application/pdf', Buffer.from('%PDF-1.7\n\u0000binary')],
    ['diagram.svg', 'image/svg+xml', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')],
  ])('records an uploaded %s as an asset', async (name, type, bytes) => {
    const result = await useCase.execute(actorId, projectId, rootFolderId, name, MimeType.create(type), bytes);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(await assetRepo.findById(result.value.fileNodeId)).not.toBeNull();
    expect(await documentRepo.findByFileNodeId(result.value.fileNodeId)).toBeNull();
  });

  it('returns fileNodeId in the success value (Asset.id equals FileNode.id)', async () => {
    const result = await useCase.execute(actorId, projectId, rootFolderId, 'photo.png', MimeType.create('image/png'), smallBytes);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.value.fileNodeId).toBeDefined();
    }
  });

  it('accepts image/png', async () => {
    const result = await useCase.execute(actorId, projectId, rootFolderId, 'photo.png', MimeType.create('image/png'), smallBytes);
    expect(result.success).toBe(true);
  });

  it('accepts application/pdf', async () => {
    const result = await useCase.execute(actorId, projectId, rootFolderId, 'report.pdf', MimeType.create('application/pdf'), smallBytes);
    expect(result.success).toBe(true);
  });

  it('accepts a file exactly at the configured size limit', async () => {
    await systemSettingRepo.set(SETTING_MAX_UPLOAD_SIZE_BYTES, '100');
    const exactBytes = Buffer.alloc(100, 0x42);
    const result = await useCase.execute(actorId, projectId, rootFolderId, 'exact.png', MimeType.create('image/png'), exactBytes);
    expect(result.success).toBe(true);
  });

  it('rejects a file one byte over the configured size limit', async () => {
    await systemSettingRepo.set(SETTING_MAX_UPLOAD_SIZE_BYTES, '100');
    const overBytes = Buffer.alloc(101, 0x42);
    const result = await useCase.execute(actorId, projectId, rootFolderId, 'over.png', MimeType.create('image/png'), overBytes);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(UploadTooLargeError);
    }
  });

  it('stores asset bytes so they can be read back after upload', async () => {
    const bytes = Buffer.from([0x89, 0x50, 0x4E, 0x47]);
    const result = await useCase.execute(actorId, projectId, rootFolderId, 'photo.png', MimeType.create('image/png'), bytes);
    expect(result.success).toBe(true);
    if (result.success) {
      const stored = await fileStore.read(projectId, FilePath.create(`/${result.value.storagePath.replace(/^\//, '')}`));
      const storedAlt = await fileStore.read(projectId, FilePath.create(result.value.storagePath));
      expect(stored ?? storedAlt).toEqual(bytes);
    }
  });

  it('falls back to defaultMaxUploadSizeBytes when DB setting is a non-numeric string', async () => {
    await systemSettingRepo.set(SETTING_MAX_UPLOAD_SIZE_BYTES, 'not-a-number');
    const smallMax = new UploadAssetUseCase(
      projectMemberRepo,
      fileNodeRepo,
      assetRepo,
      documentRepo,
      fileStore,
      systemSettingRepo,
      50, // tiny default — any file > 50 bytes must be rejected
      auditLogRepo,
      checks,
    );
    const tooBig = Buffer.alloc(100, 0x42);
    const result = await smallMax.execute(
      actorId,
      projectId,
      rootFolderId,
      'big.png',
      MimeType.create('image/png'),
      tooBig,
    );
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(UploadTooLargeError);
    }
  });

  it('falls back to defaultMaxUploadSizeBytes when DB setting is an empty string', async () => {
    await systemSettingRepo.set(SETTING_MAX_UPLOAD_SIZE_BYTES, '');
    // Number('') === 0 — every non-empty upload would be rejected regardless of the default;
    // with the fix, NaN/falsy parsed values fall back to the default.
    const smallMax = new UploadAssetUseCase(
      projectMemberRepo,
      fileNodeRepo,
      assetRepo,
      documentRepo,
      fileStore,
      systemSettingRepo,
      50,
      auditLogRepo,
      checks,
    );
    const tooBig = Buffer.alloc(100, 0x42);
    const result = await smallMax.execute(
      actorId,
      projectId,
      rootFolderId,
      'big.png',
      MimeType.create('image/png'),
      tooBig,
    );
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(UploadTooLargeError);
    }
  });

  it('returns FileNodeNotFoundError when parentId belongs to a different project', async () => {
    const otherProjectId = ProjectId.create('ff0e8400-e29b-41d4-a716-446655440099');
    const alienFolderId = FileNodeId.create('ee0e8400-e29b-41d4-a716-446655440014');
    const alienFolder = new FileNode(
      alienFolderId,
      otherProjectId,
      null,
      'alienroot',
      FileNodeType.create('folder'),
      FilePath.create('/'),
    );
    await fileNodeRepo.save(alienFolder);

    const result = await useCase.execute(actorId, projectId, alienFolderId, 'img.png', MimeType.create('image/png'), smallBytes);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(FileNodeNotFoundError);
    }
  });

  it('accepts a zero-byte (empty) file upload', async () => {
    const result = await useCase.execute(
      actorId,
      projectId,
      rootFolderId,
      'empty.adoc',
      MimeType.create('text/plain'),
      Buffer.alloc(0),
    );
    expect(result.success).toBe(true);
  });

  describe('uploaded theme files', () => {
    it('records an uploaded theme as a co-editable document, not an opaque asset', async () => {
      // A theme dragged into the tree has to co-edit exactly like one created in it. Recording it as
      // an asset gives it no Yjs state, so the editor falls back to the read-only REST path and the
      // author silently loses collaborative editing on the file the theme editor exists to serve.
      const result = await useCase.execute(
        actorId,
        projectId,
        rootFolderId,
        'corporate-theme.yml',
        MimeType.create('text/plain'),
        Buffer.from('base:\n  font-color: #333333\n'),
      );
      expect(result.success).toBe(true);
      if (!result.success) return;

      const document = await documentRepo.findByFileNodeId(result.value.fileNodeId);
      expect(document).not.toBeNull();
      expect(document?.yjsStateId).toBeDefined();
      expect(await assetRepo.findById(result.value.fileNodeId)).toBeNull();
    });

    it('recognises a theme however its name is capitalised', async () => {
      const result = await useCase.execute(
        actorId,
        projectId,
        rootFolderId,
        'Corporate-Theme.YAML',
        MimeType.create('application/octet-stream'),
        Buffer.from('base:\n'),
      );
      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(await documentRepo.findByFileNodeId(result.value.fileNodeId)).not.toBeNull();
    });

    it('records any other text upload, such as a settings.yml, as a document too', async () => {
      const result = await useCase.execute(
        actorId,
        projectId,
        rootFolderId,
        'settings.yml',
        MimeType.create('text/plain'),
        smallBytes,
      );
      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(await documentRepo.findByFileNodeId(result.value.fileNodeId)).not.toBeNull();
      expect(await assetRepo.findById(result.value.fileNodeId)).toBeNull();
    });

    it('cleans up the disk file when the document write fails', async () => {
      documentRepo.save = jest.fn().mockRejectedValue(new Error('DB down'));

      await expect(
        useCase.execute(
          actorId,
          projectId,
          rootFolderId,
          'brand-theme.yml',
          MimeType.create('text/plain'),
          smallBytes,
        ),
      ).rejects.toThrow('DB down');

      expect(await fileStore.read(projectId, FilePath.create('/brand-theme.yml'))).toBeNull();
    });
  });

  it('cleans up the disk file when assetRepo.save throws after createExclusive succeeds', async () => {
    assetRepo.save = jest.fn().mockRejectedValue(new Error('DB down'));

    await expect(
      useCase.execute(actorId, projectId, rootFolderId, 'fail.png', MimeType.create('image/png'), smallBytes)
    ).rejects.toThrow('DB down');

    // The file must have been cleaned up — no orphan on disk
    const orphan = await fileStore.read(projectId, FilePath.create('/fail.png'));
    expect(orphan).toBeNull();
  });

  it('records a file.uploaded audit log entry on successful upload', async () => {
    const result = await useCase.execute(actorId, projectId, rootFolderId, 'photo.png', MimeType.create('image/png'), smallBytes);
    expect(result.success).toBe(true);

    const entries = await auditLogRepo.findAll();
    expect(entries).toHaveLength(1);
    const entry = entries[0];
    expect(entry.action).toBe('file.uploaded');
    expect(entry.resourceType).toBe('FileNode');
    expect(entry.metadata.path).toBe('/photo.png');
    expect(entry.metadata.sizeBytes).toBe(smallBytes.length);
  });

  it('a failed audit write does NOT fail the operation and is logged', async () => {
    const throwingAudit = { save: jest.fn().mockRejectedValue(new Error('audit db down')) } as never;
    const logger = { warn: jest.fn() };
    const useCaseWithLogger = new UploadAssetUseCase(
      projectMemberRepo,
      fileNodeRepo,
      assetRepo,
      documentRepo,
      fileStore,
      systemSettingRepo,
      DEFAULT_MAX,
      throwingAudit,
      checks,
      logger,
    );

    const result = await useCaseWithLogger.execute(actorId, projectId, rootFolderId, 'photo.png', MimeType.create('image/png'), smallBytes);

    expect(result.success).toBe(true);
    expect(logger.warn).toHaveBeenCalled();
  });
  describe('checking the content', () => {
    it('refuses bytes that are not what their type says, and stores nothing', async () => {
      sniffer.refuseType('image/png');
      const result = await useCase.execute(actorId, projectId, rootFolderId, 'evil.png', MimeType.create('image/png'), Buffer.from([0x3C, 0x68, 0x00]));
      expect(result).toEqual({ success: false, error: new UnsupportedMediaTypeError(['its content is not image/png']) });
      expect(await fileNodeRepo.findByProjectId(projectId)).toHaveLength(1);
      expect(await fileStore.read(projectId, FilePath.create('/evil.png'))).toBeNull();
    });

    it('refuses an SVG outside the safe subset with the reasons, and stores nothing', async () => {
      const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
      const result = await useCase.execute(actorId, projectId, rootFolderId, 'chart.svg', MimeType.create('image/svg+xml'), svg);
      expect(result).toEqual({ success: false, error: new UnsupportedMediaTypeError(['a script element']) });
      expect(await fileStore.read(projectId, FilePath.create('/chart.svg'))).toBeNull();
    });

    it('keeps a safe SVG byte for byte', async () => {
      const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>');
      const result = await useCase.execute(actorId, projectId, rootFolderId, 'chart.svg', MimeType.create('image/svg+xml'), svg);
      expect(result.success).toBe(true);
      expect(await fileStore.read(projectId, FilePath.create('/chart.svg'))).toEqual(svg);
      expect(svgValidator.checked).toEqual([svg.toString('utf8')]);
    });

    it('says the limit when a file is too large', async () => {
      await systemSettingRepo.set(SETTING_MAX_UPLOAD_SIZE_BYTES, '50');
      const result = await useCase.execute(actorId, projectId, rootFolderId, 'big.png', MimeType.create('image/png'), Buffer.alloc(51));
      expect(result).toEqual({ success: false, error: new UploadTooLargeError(50) });
    });

    it('does not sniff editable text, which is kept as a document whatever it was declared as', async () => {
      sniffer.refuseType('text/markdown');
      const result = await useCase.execute(actorId, projectId, rootFolderId, 'README.md', MimeType.create('text/markdown'), Buffer.from('# Hi\n'));
      expect(result.success).toBe(true);
      expect(sniffer.asked).toEqual([]);
    });
  });

  describe('replacing the bytes of a binary file', () => {
    const imageId = FileNodeId.create('990e8400-e29b-41d4-a716-446655440005');
    const textId = FileNodeId.create('990e8400-e29b-41d4-a716-446655440006');
    const oldBytes = Buffer.from('old image');
    const newBytes = Buffer.from('new image bytes');
    const oldDigest = createHash('sha256').update(oldBytes).digest('hex');

    beforeEach(async () => {
      await fileNodeRepo.save(new FileNode(imageId, projectId, rootFolderId, 'logo.png', FileNodeType.create('file'), FilePath.create('/logo.png')));
      await fileStore.write(projectId, FilePath.create('/logo.png'), oldBytes);
      await assetRepo.save(new Asset(imageId, MimeType.create('image/png'), BigInt(oldBytes.length), undefined, null, oldDigest));
      await fileNodeRepo.save(new FileNode(textId, projectId, rootFolderId, 'a.adoc', FileNodeType.create('file'), FilePath.create('/a.adoc')));
      await documentRepo.save(new Document(DocumentId.create('990e8400-e29b-41d4-a716-446655440007'), textId, ContentId.create('990e8400-e29b-41d4-a716-446655440008'), YjsStateId.create('990e8400-e29b-41d4-a716-446655440009'), MimeType.create('text/asciidoc')));
    });

    it('writes the new bytes and records their type, size and digest', async () => {
      const result = await useCase.replaceContent(actorId, projectId, imageId, MimeType.create('image/webp'), newBytes, oldDigest);
      expect(result).toEqual({ success: true, value: { fileNodeId: imageId, storagePath: '/logo.png' } });
      expect(await fileStore.read(projectId, FilePath.create('/logo.png'))).toEqual(newBytes);
      const asset = await assetRepo.findById(imageId);
      expect(asset?.mimeType.value).toBe('image/webp');
      expect(asset?.sizeBytes).toBe(BigInt(newBytes.length));
      expect(asset?.sha256).toBe(createHash('sha256').update(newBytes).digest('hex'));
      const [entry] = await auditLogRepo.findAll();
      expect(entry.action).toBe('file.replaced');
      expect(entry.metadata).toEqual({ path: '/logo.png', sizeBytes: newBytes.length });
    });

    it('answers and records where the bytes went when the file was renamed meanwhile', async () => {
      const replace = assetRepo.replaceIfSha256.bind(assetRepo);
      assetRepo.replaceIfSha256 = (asset, digest, stage) =>
        replace(asset, digest, async () => {
          await fileStore.move(projectId, FilePath.create('/logo.png'), FilePath.create('/brand.png'));
          return stage(FilePath.create('/brand.png'));
        });
      const result = await useCase.replaceContent(actorId, projectId, imageId, MimeType.create('image/png'), newBytes, oldDigest);
      expect(result).toEqual({ success: true, value: { fileNodeId: imageId, storagePath: '/brand.png' } });
      expect(await fileStore.read(projectId, FilePath.create('/brand.png'))).toEqual(newBytes);
      const [entry] = await auditLogRepo.findAll();
      expect(entry.metadata).toEqual({ path: '/brand.png', sizeBytes: newBytes.length });
    });

    it('refuses new bytes that fail the upload checks and leaves the file as it was', async () => {
      sniffer.refuseType('image/png');
      const result = await useCase.replaceContent(actorId, projectId, imageId, MimeType.create('image/png'), newBytes, oldDigest);
      expect(result).toEqual({ success: false, error: new UnsupportedMediaTypeError(['its content is not image/png']) });
      expect(await fileStore.read(projectId, FilePath.create('/logo.png'))).toEqual(oldBytes);
    });

    it('refuses a viewer', async () => {
      const viewerId = UserId.create('550e8400-e29b-41d4-a716-44665544000a');
      await projectMemberRepo.addMember(new ProjectMember(projectId, viewerId, Role.create('viewer')));
      const result = await useCase.replaceContent(viewerId, projectId, imageId, MimeType.create('image/png'), newBytes, oldDigest);
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBeInstanceOf(PermissionDeniedError);
    });

    it('refuses a text file, whose changes are edits', async () => {
      const result = await useCase.replaceContent(actorId, projectId, textId, MimeType.create('text/plain'), newBytes, oldDigest);
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
    });

    it('answers not found for a file of another project or none', async () => {
      const otherProject = ProjectId.create('ff0e8400-e29b-41d4-a716-446655440099');
      await projectMemberRepo.addMember(new ProjectMember(otherProject, actorId, Role.create('editor')));
      const result = await useCase.replaceContent(actorId, otherProject, imageId, MimeType.create('image/png'), newBytes, oldDigest);
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBeInstanceOf(FileNodeNotFoundError);
    });

    it('refuses new bytes sent against a digest the file no longer has, naming the one it has, and leaves it as it was', async () => {
      const result = await useCase.replaceContent(actorId, projectId, imageId, MimeType.create('image/png'), newBytes, 'f'.repeat(64));

      expect(result).toEqual({ success: false, error: new BinaryVersionMismatchError(`sha256:${oldDigest}`) });
      const asset = await assetRepo.findById(imageId);
      expect(await fileStore.read(projectId, FilePath.create('/logo.png'))).toEqual(oldBytes);
      expect(asset?.sha256).toBe(oldDigest);
      expect(await auditLogRepo.findAll()).toEqual([]);
    });

    it('lets one of two replacements sent against the same digest land, refuses the other, and keeps the bytes of the one that landed', async () => {
      const first = Buffer.from('first new image');
      const second = Buffer.from('second new image');

      const results = await Promise.all([
        useCase.replaceContent(actorId, projectId, imageId, MimeType.create('image/png'), first, oldDigest),
        useCase.replaceContent(actorId, projectId, imageId, MimeType.create('image/png'), second, oldDigest),
      ]);

      expect(results.filter((result) => result.success)).toHaveLength(1);
      const refused = results.find((result) => !result.success);
      expect(refused?.success === false ? refused.error : null).toBeInstanceOf(BinaryVersionMismatchError);
      const landed = results[0]?.success === true ? first : second;
      const asset = await assetRepo.findById(imageId);
      const entries = await auditLogRepo.findAll();
      expect(await fileStore.read(projectId, FilePath.create('/logo.png'))).toEqual(landed);
      expect(asset?.sha256).toBe(createHash('sha256').update(landed).digest('hex'));
      expect(entries.map((entry) => entry.action)).toEqual(['file.replaced']);
    });
  });
});
