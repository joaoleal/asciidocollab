import { Document } from '../../entities/document';
import { FileNode } from '../../entities/file-node';
import { UserId } from '../../value-objects/ids/user-id';
import { FileNodeId } from '../../value-objects/ids/file-node-id';
import { FilePath } from '../../value-objects/files/file-path';
import { ProjectId } from '../../value-objects/ids/project-id';
import { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import { DocumentRepository } from '../../ports/file-tree/document.repository';
import { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import { FilesSetAside, ProjectFileStore } from '../../ports/storage/project-file-store';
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
import { clearMainFileIfMatches } from './reference-rewrite';
import { storedPath } from './relocate-node';
import { settleSetAside } from './settle-set-aside-files';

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

    // Read BEFORE the deletion: the configured main file may go with it, and its setting must not be left dangling.
    const before = await this.projectRepo?.findById(projectId);
    const mainFileId = before?.mainFileNodeId;
    // Note: deletion is allowed even while a collaboration room is open for this file. The
    // CollaborationSession row is removed by the cascade on the deleted Document, and any
    // connected clients are disconnected when the room's document disappears. Blocking the
    // delete instead would make any file the user has merely opened impossible to delete.
    const deletedIds = await this.deleteWhole(fileNode);

    let mainFileCleared = false;
    if (this.projectRepo && mainFileId && deletedIds.some((id) => id.equals(mainFileId))) {
      // The deletion may have waited for others: the project is read again, not to undo what they changed in it.
      // The database clears the setting itself with the file.
      await clearMainFileIfMatches(this.projectRepo, projectId, (id) => id.equals(mainFileId));
      const after = await this.projectRepo.findById(projectId);
      mainFileCleared = !after?.mainFileNodeId;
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
   * Deletes a file, or a folder with everything in it, all or nothing. What someone adds to it meanwhile is
   * deleted too, and what someone moves out of it is not.
   *
   * @returns The ids of all that was deleted; none when somebody else had deleted it already.
   * @throws {Error} When its content changed faster than it could be looked through; nothing is deleted then.
   */
  private async deleteWhole(node: FileNode): Promise<readonly FileNodeId[]> {
    const { projectId } = node;
    for (let look = 1; look <= MAX_LOOKS; look += 1) {
      const ids = await this.listSubtree(node);
      if (ids.length === 0) return [];
      const documents: Document[] = [];
      for (const batch of inBatches(ids, DOCUMENT_BATCH_SIZE)) documents.push(...(await this.documentRepo.findByFileNodeIds(batch)));
      if (!(await this.deleteWithFiles(node, ids))) continue;
      for (const batch of inBatches(documents, DOCUMENT_BATCH_SIZE)) await this.forget(batch);
      await this.deleteStates(projectId, documents.map((document) => document.yjsStateId));
      return ids;
    }
    throw new Error('Files were added to the folder all the time while it was deleted');
  }

  /**
   * Deletes a node's records and its file or directory. That is set aside while the database still holds the
   * node, so that whoever uses its name next never shares it, and is put back when the node stays. Should this
   * process end before either, {@link SettleSetAsideFilesUseCase} does it.
   *
   * @returns False, with nothing done, when the node does not hold just these any more.
   */
  private async deleteWithFiles(node: FileNode, ids: readonly FileNodeId[]): Promise<boolean> {
    const { fileNodeRepo, fileStore, logger } = this;
    const { projectId } = node;
    let wasAt = node.path;
    let isLastStep = false;
    let isRefused = false;
    let aside: FilesSetAside | null = null;
    const setAside = async (path: FilePath): Promise<void> => {
      isLastStep = true;
      wasAt = path;
      try {
        aside = (await fileStore?.setAside(projectId, node.id, path)) ?? null;
      } catch (error) {
        // They stay until the deletion is saved, so that a failure of the database costs nothing.
        isRefused = true;
        logger?.warn('Could not set the files of a node aside for its deletion', { projectId: projectId.value, path: path.value, error });
      }
    };
    /** Asks whether a deletion that failed was saved all the same, and gives a node that is still there its files back. */
    const isDeletedAfterAll = async (files: FilesSetAside | null): Promise<boolean> => {
      const path = await storedPath(fileNodeRepo, node.id);
      if (path === null || files === null) return path === null;
      try {
        // Without an answer nobody can have renamed anything since either.
        if (path !== undefined) return !(await settleSetAside(fileNodeRepo, files));
        logger?.warn('The database did not say whether it deleted a node; its files are kept', { projectId: projectId.value, path: wasAt.value });
        await files.putBack(wasAt);
      } catch (error) {
        logger?.warn('Could not put the files of a node back that was not deleted; trying again later', { projectId: projectId.value, path: wasAt.value, error });
      }
      return false;
    };
    try {
      if (!(await fileNodeRepo.deleteWithFiles(node.id, ids, setAside))) return false;
    } catch (error) {
      // The answer of a deletion that was saved can get lost.
      if (!isLastStep || !(await isDeletedAfterAll(aside))) throw error;
    }
    await this.removeFiles(node, wasAt, aside, isRefused);
    return true;
  }

  /** Removes the files of a deleted node: those set aside, or, when the disk refused that, those still in their place. */
  private async removeFiles({ projectId, type }: FileNode, wasAt: FilePath, aside: FilesSetAside | null, isRefused: boolean): Promise<void> {
    const { fileStore } = this;
    try {
      if (aside) await aside.discard();
      else if (isRefused) await (type.value === 'folder' ? fileStore?.removeDirectory(projectId, wasAt) : fileStore?.remove(projectId, wasAt));
    } catch (error) {
      this.logger?.warn('Could not remove the files of a deleted node', {
        projectId: projectId.value,
        path: wasAt.value,
        error: error instanceof Error ? error.message : 'unknown',
      });
    }
  }

  /** Deletes the documents of deleted nodes. A database that deletes them along needs no such call, so a failure is only logged. */
  private async forget(documents: readonly Document[]): Promise<void> {
    try {
      await this.documentRepo.deleteMany(documents.map((document) => document.id));
    } catch (error) {
      this.logger?.warn('Could not delete the documents of deleted files again', { documents: documents.length, error });
    }
  }

  /**
   * Deletes the live states of deleted documents. A failure is ignored: the DB records are already deleted, so the
   * deletion is semantically complete. The orphaned blob will need manual cleanup.
   */
  private async deleteStates(projectId: ProjectId, ids: readonly YjsStateId[]): Promise<void> {
    const { yjsStateStore } = this;
    if (!yjsStateStore) return;
    for (const stateIds of inBatches(ids, STATE_CLEANUP_CONCURRENCY)) {
      await Promise.allSettled(stateIds.map((stateId) => yjsStateStore.delete(projectId, stateId)));
    }
  }

  /** Lists a node and everything beneath it; nothing when it is gone. */
  private async listSubtree({ id: topId, projectId, type }: FileNode): Promise<FileNodeId[]> {
    if (type.value === 'file') return (await this.fileNodeRepo.findById(topId)) ? [topId] : [];
    const childrenOf = new Map<string, FileNodeId[]>();
    const subtree: FileNodeId[] = [];
    for (const { id, parentId } of await this.fileNodeRepo.findByProjectId(projectId)) {
      if (id.equals(topId)) subtree.push(id);
      if (parentId === null) continue;
      const siblings = childrenOf.get(parentId.value);
      if (siblings) siblings.push(id);
      else childrenOf.set(parentId.value, [id]);
    }
    // Grows while it is walked: each node adds its children behind it.
    for (const id of subtree) subtree.push(...(childrenOf.get(id.value) ?? []));
    return subtree;
  }
}

/** How often a folder is looked through because something was added to it meanwhile. */
const MAX_LOOKS = 20;

/** How many documents one statement names: few round trips, and far below any parameter limit. */
const DOCUMENT_BATCH_SIZE = 500;

/** How many collaborative state files are removed at the same time. */
const STATE_CLEANUP_CONCURRENCY = 16;

/** Splits a list into consecutive runs of at most `size`. */
function inBatches<T>(items: readonly T[], size: number): T[][] {
  const batches: T[][] = [];
  for (let start = 0; start < items.length; start += size) batches.push(items.slice(start, start + size));
  return batches;
}
