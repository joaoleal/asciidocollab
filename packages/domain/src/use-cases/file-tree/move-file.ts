import { UserId } from '../../value-objects/ids/user-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import { FileNodeId } from '../../value-objects/ids/file-node-id';
import { FilePath } from '../../value-objects/files/file-path';
import { isAsciiDocumentFileName } from '../../value-objects/files/asciidoc-file-name';
import { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import { DocumentRepository } from '../../ports/file-tree/document.repository';
import { ProjectFileStore } from '../../ports/storage/project-file-store';
import { CollaborativeContentEditor } from '../../ports/storage/collaborative-content-editor';
import { CollaborativeContentReader } from '../../ports/storage/collaborative-content-reader';
import { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import { ProjectRenderConfigRepository } from '../../ports/project/project-render-config.repository';
import { ProjectRepository } from '../../ports/project/project.repository';
import { Logger } from '../../ports/observability/logger';
import { RequestContext } from '../../types/request-context';
import { recordAuthorizationDenial, recordAuditSuccess } from '../audit-recording';
import { AUDIT_FILE_MOVED } from '../../audit-actions';
import { PermissionDeniedError } from '../../errors/common/permission-denied';
import { FileNodeNotFoundError } from '../../errors/file-tree/file-node-not-found';
import { CannotDeleteRootFolderError } from '../../errors/file-tree/cannot-delete-root-folder';
import { DomainError } from '../../errors/domain-error';
import { Result } from '../../types/result';
import { FileNode } from '../../entities/file-node';
import { Timestamps } from '../../value-objects/common/timestamps';
import { cascadePathUpdate, buildParentPath, pathForNewName } from './file-tree-helpers';
import {
  rewriteReferencesForPathChanges,
  capturePathChanges,
  clearMainFileIfMatches,
  type RenderAttributesOf,
  type ReferenceWarning,
} from './reference-rewrite';

/** Moves a file or folder to a different parent folder within the same project. */
export class MoveFileUseCase {
  /** Initializes the use case with the repositories and file store required to move a node. */
  constructor(
    private readonly projectMemberRepo: ProjectMemberRepository,
    private readonly fileNodeRepo: FileNodeRepository,
    private readonly fileStore: ProjectFileStore,
    private readonly auditLogRepo: AuditLogRepository,
    private readonly logger?: Logger,
    // Optional pair: when both are supplied, references in a file that is a collaborative Document
    // are rewritten through the Yjs source of truth instead of the file store (avoids live-clobber).
    private readonly documentRepo?: Pick<DocumentRepository, 'findByFileNodeId'>,
    private readonly collaborativeContentEditor?: CollaborativeContentEditor,
    // Optional: lets the reference-rewrite SCAN read a referencing file's live Yjs content so an
    // unsaved reference is still found and corrected (mirrors the symbol-rename scan).
    private readonly collaborativeContentReader?: CollaborativeContentReader,
    // Optional: the main file and the project-wide `imagesdir` render option, so an image reference
    // is found where it is rendered from (the main file's `:imagesdir:` reaches the files it includes).
    private readonly projectRepo?: Pick<ProjectRepository, 'findById' | 'save'>,
    private readonly renderConfigRepo?: Pick<ProjectRenderConfigRepository, 'findByProjectId'>,
    // Optional: the attributes a render configuration sets, so conditions on any option are decided as rendered.
    private readonly renderAttributes?: RenderAttributesOf,
  ) {}

  /**
   * Validates membership, moves the file on disk to its new parent path, and updates the database record.
   *
   * @param actorId - The user who moves it.
   * @param projectId - The project it is in.
   * @param fileNodeId - The file or folder.
   * @param newParentId - The folder it goes into.
   * @param context - The request origin.
   * @param newName - Its name there; left out, it keeps its own.
   * @returns Where it is now and what references could not be rewritten, or why it did not move.
   * @throws {Error} Only on a storage failure.
   */
  async execute(
    actorId: UserId,
    projectId: ProjectId,
    fileNodeId: FileNodeId,
    newParentId: FileNodeId,
    context?: RequestContext,
    newName?: string,
  ): Promise<Result<{ fileNodeId: FileNodeId; newPath: FilePath; mainFileCleared: boolean; referenceWarnings: ReferenceWarning[] }, DomainError>> {
    // Moving a file mutates the project's structure, so it requires write access
    // (editor or owner). A viewer — including every member of a read-only shared
    // project such as the bundled demo — is denied here.
    const member = await this.projectMemberRepo.findByCompositeKey(projectId, actorId);
    const role = member?.role.value;
    if (role !== 'owner' && role !== 'editor') {
      await recordAuthorizationDenial(this.auditLogRepo, {
        actorId,
        projectId,
        resourceType: 'FileNode',
        resourceId: fileNodeId.value,
        reason: member ? 'insufficient_role' : 'not_a_project_member',
        context,
      }, this.logger);
      return { success: false, error: new PermissionDeniedError() };
    }

    const fileNode = await this.fileNodeRepo.findById(fileNodeId);
    if (!fileNode || fileNode.projectId.value !== projectId.value) {
      return { success: false, error: new FileNodeNotFoundError(fileNodeId.value) };
    }

    if (fileNode.parentId === null) {
      return { success: false, error: new CannotDeleteRootFolderError(fileNodeId.value) };
    }

    const newParent = await this.fileNodeRepo.findById(newParentId);
    if (!newParent || newParent.type.value !== 'folder' || newParent.projectId.value !== projectId.value) {
      return { success: false, error: new FileNodeNotFoundError(newParentId.value) };
    }

    const parentPath = buildParentPath(newParent.path.value);
    const name = newName ?? fileNode.name;
    // A name the node already has is kept as it is, whatever today's rules for new names say.
    const named: Result<FilePath, DomainError> =
      name === fileNode.name ? { success: true, value: FilePath.create(`${parentPath}${name}`) } : pathForNewName(parentPath, name);
    if (!named.success) return named;
    const newPath = named.value;

    const moveResult = await this.fileStore.move(projectId, fileNode.path, newPath);
    if (!moveResult.success) {
      return { success: false, error: moveResult.error };
    }

    const updated = new FileNode(
      fileNode.id,
      fileNode.projectId,
      newParentId,
      name,
      fileNode.type,
      newPath,
      new Timestamps(fileNode.createdAt, new Date()),
    );
    // Capture the old → new path map BEFORE the cascade rewrites descendant paths,
    // so references to the moved node (and, for a folder, all its descendants) can
    // be rewritten below.
    const pathChanges = await capturePathChanges(this.fileNodeRepo, fileNode, newPath);

    await this.fileNodeRepo.save(updated);

    if (fileNode.type.value === 'folder') {
      await cascadePathUpdate(this.fileNodeRepo, fileNodeId, fileNode.path.value + '/', newPath.value + '/');
    }

    // Best-effort: the move has already persisted to disk + DB, so a
    // reference-rewrite I/O failure must not fail the move — log and continue,
    // mirroring how audit-write failures are handled.
    let referenceWarnings: ReferenceWarning[] = [];
    try {
      ({ warnings: referenceWarnings } = await rewriteReferencesForPathChanges(
        {
          fileNodeRepo: this.fileNodeRepo,
          fileStore: this.fileStore,
          ...(this.documentRepo && { documentRepo: this.documentRepo }),
          ...(this.collaborativeContentEditor && { collaborativeContentEditor: this.collaborativeContentEditor }),
          ...(this.collaborativeContentReader && { collaborativeContentReader: this.collaborativeContentReader }),
          ...(this.logger && { logger: this.logger }),
          ...(this.projectRepo && { projectRepo: this.projectRepo }),
          ...(this.renderConfigRepo && { renderConfigRepo: this.renderConfigRepo }),
          ...(this.renderAttributes && { renderAttributes: this.renderAttributes }),
        },
        projectId,
        pathChanges,
      ));
    } catch (error) {
      this.logger?.warn('Cross-file reference rewrite failed after move', { error, fileNodeId: fileNodeId.value });
    }

    // A move keeps the file's identity, so a configured main file keeps pointing at it, unless its new
    // name is no AsciiDoc document's.
    const mainFileCleared =
      this.projectRepo !== undefined && fileNode.type.value === 'file' && name !== fileNode.name && !isAsciiDocumentFileName(name)
        ? await clearMainFileIfMatches(this.projectRepo, projectId, (mainFileNodeId) => mainFileNodeId.equals(fileNodeId))
        : false;

    await recordAuditSuccess(this.auditLogRepo, {
      actorId,
      projectId,
      action: AUDIT_FILE_MOVED,
      resourceType: 'FileNode',
      resourceId: fileNodeId.value,
      metadata: { from: fileNode.path.value, to: newPath.value },
      context,
    }, this.logger);

    return { success: true, value: { fileNodeId, newPath, mainFileCleared, referenceWarnings } };
  }
}
