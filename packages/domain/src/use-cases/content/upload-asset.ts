import { UserId } from '../../value-objects/ids/user-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import { FileNodeId } from '../../value-objects/ids/file-node-id';
import { buildParentPath, pathForNewName } from '../file-tree/file-tree-helpers';
import { MimeType } from '../../value-objects/files/mime-type';
import { FileNodeType } from '../../value-objects/files/file-node-type';
import { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import { AssetRepository } from '../../ports/file-tree/asset.repository';
import { DocumentRepository } from '../../ports/file-tree/document.repository';
import { SystemSettingRepository } from '../../ports/admin/system-setting.repository';
import { ProjectFileStore } from '../../ports/storage/project-file-store';
import { PermissionDeniedError } from '../../errors/common/permission-denied';
import { FileNodeNotFoundError } from '../../errors/file-tree/file-node-not-found';
import { ValidationError } from '../../errors/common/validation-error';
import { DomainError } from '../../errors/domain-error';
import { Result } from '../../types/result';
import { FileNode } from '../../entities/file-node';
import { Asset } from '../../entities/asset';
import { Document } from '../../entities/document';
import { ContentId } from '../../value-objects/ids/content-id';
import { YjsStateId } from '../../value-objects/ids/yjs-state-id';
import { DocumentId } from '../../value-objects/ids/document-id';
import { documentMimeType, projectFileKind } from '../../value-objects/files/project-file-kind';
import { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import { RequestContext } from '../../types/request-context';
import { Logger } from '../../ports/observability/logger';
import { recordAuditSuccess } from '../audit-recording';
import { AUDIT_FILE_REPLACED, AUDIT_FILE_UPLOADED } from '../../audit-actions';
import type { MediaTypeSniffer } from '../../ports/content/media-type-sniffer';
import type { SvgValidator } from '../../ports/content/svg-validator';
import { UploadTooLargeError } from '../../errors/content/upload-too-large';
import { BinaryVersionMismatchError } from '../../errors/content/binary-version-mismatch';
import { UploadValidation } from './upload-validation';
import { createHash, randomUUID } from 'crypto';
import { removeUnrecordedFile } from '../remove-unrecorded-file';

/** The checks every binary upload passes, shared with every other writer of uploaded bytes. */
export interface UploadContentChecks {
  /** Tells whether bytes are what their type says. */
  readonly sniffer: MediaTypeSniffer;
  /** Decides whether an SVG uses only the safe subset. */
  readonly svgValidator: SvgValidator;
}

/**
 * Saves an uploaded file and records what it is: editable text becomes a co-editable document, anything
 * else an asset, by the rule every path that stores a file applies ({@link projectFileKind}). A binary file
 * passes {@link UploadValidation} first: the size limit, an accepted type its bytes bear out, and the safe
 * subset for SVG. It also replaces the bytes of an existing binary file, under the same checks.
 */
export class UploadAssetUseCase {
  private readonly validation: UploadValidation;

  /**
   * @param projectMemberRepo - Who may write to the project.
   * @param fileNodeRepo - The file tree.
   * @param assetRepo - Binary files' type, size and digest.
   * @param documentRepo - Text files' live documents.
   * @param fileStore - Where the bytes are kept.
   * @param systemSettingRepo - The administrator's upload limit.
   * @param defaultMaxUploadSizeBytes - The configured upload limit.
   * @param auditLogRepo - Where uploads are recorded.
   * @param checks - The sniffer and SVG validator every binary file passes.
   * @param logger - Sink for a record that failed.
   */
  constructor(
    private readonly projectMemberRepo: ProjectMemberRepository,
    private readonly fileNodeRepo: FileNodeRepository,
    private readonly assetRepo: AssetRepository,
    private readonly documentRepo: DocumentRepository,
    private readonly fileStore: ProjectFileStore,
    systemSettingRepo: SystemSettingRepository,
    defaultMaxUploadSizeBytes: number,
    private readonly auditLogRepo: AuditLogRepository,
    checks: UploadContentChecks,
    private readonly logger?: Logger,
  ) {
    this.validation = new UploadValidation({ ...checks, settings: systemSettingRepo, defaultMaxBytes: defaultMaxUploadSizeBytes });
  }

  /**
   * Validates membership and the content, stores the bytes, and creates the file node and its document or
   * asset record.
   *
   * @param actorId - Who uploads; an editor or owner.
   * @param projectId - Where the file goes.
   * @param parentId - The folder the file goes in.
   * @param filename - The name it is stored under.
   * @param mimeType - The type it was declared as.
   * @param bytes - The whole file.
   * @param context - Where the request came from, for the audit.
   * @returns The new file and its path; or a refusal, a size, type or name problem, a missing folder or a
   *   file already there.
   * @throws {Error} Only on a storage failure; the bytes are removed again then.
   */
  async execute(
    actorId: UserId,
    projectId: ProjectId,
    parentId: FileNodeId,
    filename: string,
    mimeType: MimeType,
    bytes: Buffer,
    context?: RequestContext,
  ): Promise<Result<{ fileNodeId: FileNodeId; storagePath: string }, DomainError>> {
    // Uploading an asset adds a file to the project, so it requires write access
    // (editor or owner). A viewer — including every member of a read-only shared
    // project such as the bundled demo — is denied here.
    if (!(await this.mayWrite(actorId, projectId))) return { success: false, error: new PermissionDeniedError() };

    // Editable text is stored as a document with a text type whatever the browser called it (`.md`,
    // `.json`, `.yml`…), so only its size is checked; anything kept as an asset passes every check.
    const isDocument = projectFileKind(filename, bytes) === 'document';
    if (isDocument) {
      const limit = await this.validation.limitBytes();
      if (bytes.length > limit) return { success: false, error: new UploadTooLargeError(limit) };
    } else {
      const checked = await this.validation.check(mimeType.value, bytes, filename);
      if (!checked.success) return checked;
    }

    const parent = await this.fileNodeRepo.findById(parentId);
    if (!parent || parent.type.value !== 'folder' || parent.projectId.value !== projectId.value) {
      return { success: false, error: new FileNodeNotFoundError(parentId.value) };
    }

    const named = pathForNewName(buildParentPath(parent.path.value), filename);
    if (!named.success) return named;
    const filePath = named.value;
    const storagePath = filePath.value;

    const storeResult = await this.fileStore.createExclusive(projectId, filePath, bytes);
    if (!storeResult.success) {
      return { success: false, error: storeResult.error };
    }

    try {
      const fileNodeId = FileNodeId.create(randomUUID());
      const fileNode = new FileNode(fileNodeId, projectId, parentId, filename, FileNodeType.create('file'), filePath);
      await this.fileNodeRepo.save(fileNode);

      // Text is an editable file, not an opaque blob: it must arrive with the Yjs state that makes it
      // co-editable, exactly as if it had been created in the tree. Recorded as an asset it would have
      // none, and the editor would fall back to its read-only path.
      if (isDocument) {
        const document = new Document(
          DocumentId.create(randomUUID()),
          fileNodeId,
          ContentId.create(randomUUID()),
          YjsStateId.create(randomUUID()),
          MimeType.create(documentMimeType(mimeType.value)),
        );
        await this.documentRepo.save(document);
      } else {
        // Asset.id == FileNode.id (1:1 FK relationship)
        await this.assetRepo.save(assetOf(fileNodeId, mimeType, bytes));
      }

      await this.record(actorId, projectId, AUDIT_FILE_UPLOADED, fileNodeId, storagePath, bytes, context);
      return { success: true, value: { fileNodeId, storagePath } };
    } catch (error) {
      await removeUnrecordedFile(this.fileStore, projectId, filePath, this.logger);
      throw error;
    }
  }

  /**
   * Replaces the bytes of an existing binary file, under the same checks as an upload, when they are still
   * those the writer read. The new bytes go in only while the file's digest is the one it read, so of two
   * writers who read the same bytes one lands and the other is told the file changed, with nothing of its
   * own written. A text file is refused: its changes are edits to its live document.
   *
   * @param actorId - Who replaces it; an editor or owner.
   * @param projectId - Where the file is.
   * @param fileNodeId - The binary file.
   * @param mimeType - The type the new bytes are declared as.
   * @param bytes - The whole new file.
   * @param expectedSha256 - The digest of the bytes the writer read, which the file must still have.
   * @param context - Where the request came from, for the audit.
   * @returns The file and its path; or a refusal, a size or type problem, a missing file, a text file, or
   *   `BinaryVersionMismatchError` naming the file's version when its bytes are no longer those read.
   * @throws {Error} Only on a storage failure; the file and its record are then as they were.
   */
  async replaceContent(
    actorId: UserId,
    projectId: ProjectId,
    fileNodeId: FileNodeId,
    mimeType: MimeType,
    bytes: Buffer,
    expectedSha256: string,
    context?: RequestContext,
  ): Promise<Result<{ fileNodeId: FileNodeId; storagePath: string }, DomainError>> {
    if (!(await this.mayWrite(actorId, projectId))) return { success: false, error: new PermissionDeniedError() };
    const node = await this.fileNodeRepo.findById(fileNodeId);
    if (node === null || node.type.value !== 'file' || !node.projectId.equals(projectId)) {
      return { success: false, error: new FileNodeNotFoundError(fileNodeId.value) };
    }
    if ((await this.assetRepo.findById(fileNodeId)) === null) {
      return { success: false, error: new ValidationError('Only a binary file can be replaced; change a text file with edits') };
    }
    const checked = await this.validation.check(mimeType.value, bytes, node.path.value);
    if (!checked.success) return checked;
    const swapped = await this.assetRepo.replaceIfSha256(assetOf(fileNodeId, mimeType, bytes), expectedSha256, () =>
      this.fileStore.stage(projectId, node.path, bytes),
    );
    if (!swapped) {
      const current = await this.assetRepo.findById(fileNodeId);
      if (current === null) return { success: false, error: new FileNodeNotFoundError(fileNodeId.value) };
      return { success: false, error: new BinaryVersionMismatchError(`sha256:${current.sha256 ?? ''}`) };
    }
    await this.record(actorId, projectId, AUDIT_FILE_REPLACED, fileNodeId, node.path.value, bytes, context);
    return { success: true, value: { fileNodeId, storagePath: node.path.value } };
  }

  /** Tells whether the person may add or change files: an editor or owner of the project. */
  private async mayWrite(actorId: UserId, projectId: ProjectId): Promise<boolean> {
    const member = await this.projectMemberRepo.findByCompositeKey(projectId, actorId);
    const role = member?.role.value;
    return role === 'owner' || role === 'editor';
  }

  /** Records an upload or replacement; a failure is logged and never fails it. */
  private async record(
    actorId: UserId,
    projectId: ProjectId,
    action: string,
    fileNodeId: FileNodeId,
    path: string,
    bytes: Buffer,
    context: RequestContext | undefined,
  ): Promise<void> {
    await recordAuditSuccess(
      this.auditLogRepo,
      { actorId, projectId, action, resourceType: 'FileNode', resourceId: fileNodeId.value, metadata: { path, sizeBytes: bytes.length }, context },
      this.logger,
    );
  }
}

/**
 * Builds the record of a binary file with the digest of the bytes just written.
 *
 * @param fileNodeId - The binary file the record is for.
 * @param mimeType - The type the bytes are stored as.
 * @param bytes - The bytes written.
 * @returns The record, carrying the digest.
 */
function assetOf(fileNodeId: FileNodeId, mimeType: MimeType, bytes: Buffer): Asset {
  return new Asset(fileNodeId, mimeType, BigInt(bytes.length), undefined, null, createHash('sha256').update(bytes).digest('hex'));
}
