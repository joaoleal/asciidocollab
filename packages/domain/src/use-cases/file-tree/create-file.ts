import { UserId } from '../../value-objects/ids/user-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import { FileNodeId } from '../../value-objects/ids/file-node-id';
import { FilePath } from '../../value-objects/files/file-path';
import { MimeType } from '../../value-objects/files/mime-type';
import { ContentId } from '../../value-objects/ids/content-id';
import { YjsStateId } from '../../value-objects/ids/yjs-state-id';
import { DocumentId } from '../../value-objects/ids/document-id';
import { FileNodeType } from '../../value-objects/files/file-node-type';
import { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import { DocumentRepository } from '../../ports/file-tree/document.repository';
import { AssetRepository } from '../../ports/file-tree/asset.repository';
import { ProjectFileStore } from '../../ports/storage/project-file-store';
import { PermissionDeniedError } from '../../errors/common/permission-denied';
import { addToFolder } from './add-to-folder';
import { DomainError } from '../../errors/domain-error';
import { Result } from '../../types/result';
import { Document } from '../../entities/document';
import { Asset } from '../../entities/asset';
import { documentMimeType, projectFileKind } from '../../value-objects/files/project-file-kind';
import { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import { Logger } from '../../ports/observability/logger';
import { RequestContext } from '../../types/request-context';
import { recordAuthorizationDenial, recordAuditSuccess } from '../audit-recording';
import { AUDIT_FILE_CREATED } from '../../audit-actions';
import { randomUUID } from 'crypto';
import { removeUnrecordedFile } from '../remove-unrecorded-file';

/**
 * Creates a file in the tree and its content on disk. What it is follows the rule every path that stores a
 * file applies ({@link projectFileKind}): a new, empty file is an editable document, unless its name is
 * that of a binary format (a picture, a PDF…), which is an asset.
 */
export class CreateFileUseCase {
  /** Initializes the use case with the repositories and file store required to create a file. */
  constructor(
    private readonly projectMemberRepo: ProjectMemberRepository,
    private readonly fileNodeRepo: FileNodeRepository,
    private readonly documentRepo: DocumentRepository,
    private readonly assetRepo: AssetRepository,
    private readonly fileStore: ProjectFileStore,
    private readonly auditLogRepo: AuditLogRepository,
    private readonly logger?: Logger,
  ) {}

  /** Validates membership, creates the file on disk and in the database, and returns the new node's ID and path. */
  async execute(
    actorId: UserId,
    projectId: ProjectId,
    parentId: FileNodeId,
    name: string,
    mimeType: MimeType,
    initialContent: Buffer,
    context?: RequestContext,
  ): Promise<Result<{ fileNodeId: FileNodeId; path: FilePath }, DomainError>> {
    // Creating a file mutates the project's structure, so it requires write
    // access (editor or owner). A viewer — including every member of a read-only
    // shared project such as the bundled demo — is denied here, mirroring the
    // role gate already enforced by content replace/rename.
    const member = await this.projectMemberRepo.findByCompositeKey(projectId, actorId);
    const role = member?.role.value;
    if (role !== 'owner' && role !== 'editor') {
      await recordAuthorizationDenial(this.auditLogRepo, {
        actorId,
        projectId,
        resourceType: 'Project',
        resourceId: projectId.value,
        reason: member ? 'insufficient_role' : 'not_a_project_member',
        context,
      }, this.logger);
      return { success: false, error: new PermissionDeniedError() };
    }

    let made: FilePath | undefined;
    try {
      const added = await addToFolder(this.fileNodeRepo, { projectId, parentId, name, type: FileNodeType.create('file') }, async (path) => {
        const stored = await this.fileStore.createExclusive(projectId, path, initialContent);
        if (stored.success) made = path;
        return stored;
      });
      if (!added.success) return added;
      const { id: fileNodeId, path: newPath } = added.value;

      await (projectFileKind(newPath.value, initialContent) === 'document'
        ? this.documentRepo.save(
            new Document(
              DocumentId.create(randomUUID()),
              fileNodeId,
              ContentId.create(randomUUID()),
              YjsStateId.create(randomUUID()),
              MimeType.create(documentMimeType(mimeType.value)),
            ),
          )
        : // The type a new file is created with describes text; a picture's bytes are still to come.
          this.assetRepo.save(new Asset(fileNodeId, MimeType.create('application/octet-stream'), BigInt(initialContent.length))));

      await recordAuditSuccess(this.auditLogRepo, {
        actorId,
        projectId,
        action: AUDIT_FILE_CREATED,
        resourceType: 'FileNode',
        resourceId: fileNodeId.value,
        metadata: { path: newPath.value },
        context,
      }, this.logger);

      return { success: true, value: { fileNodeId, path: newPath } };
    } catch (error) {
      if (made) await removeUnrecordedFile(this.fileStore, projectId, made, this.logger);
      throw error;
    }
  }
}
