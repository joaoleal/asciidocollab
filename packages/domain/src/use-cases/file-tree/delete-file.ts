import { UserId } from '../../value-objects/ids/user-id';
import { FileNodeId } from '../../value-objects/ids/file-node-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import { DocumentRepository } from '../../ports/file-tree/document.repository';
import { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import { ProjectFileStore } from '../../ports/storage/project-file-store';
import { YjsStateStore } from '../../ports/storage/yjs-state-store';
import { YjsStateId } from '../../value-objects/ids/yjs-state-id';
import { PermissionDeniedError } from '../../errors/common/permission-denied';
import { FileNodeNotFoundError } from '../../errors/file-tree/file-node-not-found';
import { CannotDeleteRootFolderError } from '../../errors/file-tree/cannot-delete-root-folder';
import { DomainError } from '../../errors/domain-error';
import { Result } from '../../types/result';
import { Logger } from '../../ports/observability/logger';
import { RequestContext } from '../../types/request-context';
import { recordAuthorizationDenial, recordAuditSuccess } from '../audit-recording';
import { ProjectRepository } from '../../ports/project/project.repository';
import { removeUnrecordedFile } from '../remove-unrecorded-file';

/**
 * Deletes a file or folder (and its descendants) from a project.
 * Requires the actorId to be a member of the project.
 * The root folder cannot be deleted.
 */
export class DeleteFileUseCase {
  /** Creates a new DeleteFileUseCase instance. */
  constructor(
    private readonly projectMemberRepo: ProjectMemberRepository,
    private readonly fileNodeRepo: FileNodeRepository,
    private readonly documentRepo: DocumentRepository,
    private readonly auditLogRepo: AuditLogRepository,
    private readonly fileStore?: ProjectFileStore,
    private readonly yjsStateStore?: YjsStateStore,
    private readonly logger?: Logger,
    // Optional: when injected, clears the project main-file configuration if the
    // deleted file (or a file beneath a deleted folder) was the main file.
    private readonly projectRepo?: ProjectRepository,
  ) {}

  /**
   * Deletes a file or folder (and its descendants) from a project.
   *
   * @param actorId - The user requesting the deletion.
   * @param fileNodeId - The file or folder to delete.
   * @param projectId - The project containing the file or folder.
   * @returns Void on success.
   * On failure returns `PermissionDeniedError` if `actorId` is not a project member,
   * `FileNodeNotFoundError` if the file node does not exist, or
   * `CannotDeleteRootFolderError` if the target is the project root folder.
   */
  async execute(
    actorId: UserId,
    fileNodeId: FileNodeId,
    projectId: ProjectId,
    context?: RequestContext,
  ): Promise<Result<{ mainFileCleared: boolean }, DomainError>> {
    // Deleting a file mutates the project's structure, so it requires write
    // access (editor or owner). A viewer — including every member of a read-only
    // shared project such as the bundled demo — is denied here.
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

    // Hoist document lookup to avoid a second DB round-trip in the deletion path below.
    const document = fileNode.type.value === 'file'
      ? await this.documentRepo.findByFileNodeId(fileNodeId)
      : null;

    // decide BEFORE deletion whether the configured main file is removed by
    // this operation (the file itself, or a file beneath a deleted folder), so the
    // configuration can be cleared rather than left dangling.
    const projectForMainFile = this.projectRepo ? await this.projectRepo.findById(projectId) : null;
    let mainFileAffected = false;
    if (projectForMainFile?.mainFileNodeId) {
      const mainFileNodeId = projectForMainFile.mainFileNodeId;
      if (fileNode.type.value === 'file') {
        mainFileAffected = mainFileNodeId.value === fileNodeId.value;
      } else {
        const mainFileNode = await this.fileNodeRepo.findById(mainFileNodeId);
        mainFileAffected = mainFileNode !== null && mainFileNode.path.value.startsWith(fileNode.path.value + '/');
      }
    }

    // Note: deletion is allowed even while a collaboration room is open for this file. The
    // CollaborationSession row is removed by the cascade on the deleted Document, and any
    // connected clients are disconnected when the room's document disappears. Blocking the
    // delete instead would make any file the user has merely opened impossible to delete.
    if (fileNode.type.value === 'file') {
      if (document) {
        await this.documentRepo.delete(document.id);
      }
      await this.fileNodeRepo.delete(fileNodeId);
      // Filesystem cleanup after DB deletions (RT-5 ordering)
      if (this.fileStore) {
        await removeUnrecordedFile(this.fileStore, projectId, fileNode.path, this.logger);
      }
      if (document && this.yjsStateStore) {
        try {
          await this.yjsStateStore.delete(projectId, document.yjsStateId);
        } catch {
          // Yjs state cleanup failed; DB records are already deleted so the deletion
          // is semantically complete. The orphaned blob will need manual cleanup.
        }
      }
    } else {
      await this.deleteFolderRecursively(fileNodeId, projectId);
      if (this.fileStore) {
        await this.fileStore.removeDirectory(projectId, fileNode.path);
      }
    }

    let mainFileCleared = false;
    if (mainFileAffected && projectForMainFile && this.projectRepo) {
      projectForMainFile.setMainFile(null);
      await this.projectRepo.save(projectForMainFile);
      mainFileCleared = true;
    }

    await recordAuditSuccess(this.auditLogRepo, {
      actorId,
      projectId,
      action: 'file.deleted',
      resourceType: 'FileNode',
      resourceId: fileNodeId.value,
      context,
    }, this.logger);

    return { success: true, value: { mainFileCleared } };
  }

  /**
   * Deletes a folder's whole subtree in batches, the deepest nodes first, so that an interruption
   * leaves a smaller but intact tree rather than files without a parent.
   */
  private async deleteFolderRecursively(folderId: FileNodeId, projectId: ProjectId): Promise<void> {
    const subtree = await this.listSubtree(folderId, projectId);
    const yjsStateIds: YjsStateId[] = [];

    for (const ids of inBatches(subtree.toReversed(), DELETE_BATCH_SIZE)) {
      const documents = await this.documentRepo.findByFileNodeIds([...ids]);
      await this.documentRepo.deleteMany(documents.map((document) => document.id));
      await this.fileNodeRepo.deleteMany(ids);
      yjsStateIds.push(...documents.map((document) => document.yjsStateId));
    }

    const { yjsStateStore } = this;
    if (!yjsStateStore) return;
    for (const stateIds of inBatches(yjsStateIds, STATE_CLEANUP_CONCURRENCY)) {
      // A failed cleanup is ignored: the DB records are already deleted, so the deletion is
      // semantically complete. The orphaned blob will need manual cleanup.
      await Promise.allSettled(stateIds.map((stateId) => yjsStateStore.delete(projectId, stateId)));
    }
  }

  /** Lists a folder and everything beneath it, every parent before its children. */
  private async listSubtree(folderId: FileNodeId, projectId: ProjectId): Promise<FileNodeId[]> {
    const childrenOf = new Map<string, FileNodeId[]>();
    for (const node of await this.fileNodeRepo.findByProjectId(projectId)) {
      if (node.parentId === null) continue;
      const siblings = childrenOf.get(node.parentId.value);
      if (siblings) siblings.push(node.id);
      else childrenOf.set(node.parentId.value, [node.id]);
    }
    const subtree = [folderId];
    // Grows while it is walked: each node adds its children behind it.
    for (const id of subtree) subtree.push(...(childrenOf.get(id.value) ?? []));
    return subtree;
  }
}

/** How many nodes one delete statement names: few round trips, and far below any parameter limit. */
const DELETE_BATCH_SIZE = 500;

/** How many collaborative state files are removed at the same time. */
const STATE_CLEANUP_CONCURRENCY = 16;

/** Splits a list into consecutive runs of at most `size`. */
function inBatches<T>(items: readonly T[], size: number): T[][] {
  const batches: T[][] = [];
  for (let start = 0; start < items.length; start += size) batches.push(items.slice(start, start + size));
  return batches;
}
