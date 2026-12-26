import { randomUUID } from 'crypto';
import { FileNode } from '../../entities/file-node';
import { ProjectId } from '../../value-objects/ids/project-id';
import { FileNodeId } from '../../value-objects/ids/file-node-id';
import { FileNodeType } from '../../value-objects/files/file-node-type';
import { FilePath } from '../../value-objects/files/file-path';
import { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import { FileConflictError } from '../../errors/file-tree/file-conflict';
import { FileNodeNotFoundError } from '../../errors/file-tree/file-node-not-found';
import { DomainError } from '../../errors/domain-error';
import { Result } from '../../types/result';
import { buildParentPath, pathForNewName } from './file-tree-helpers';

/** How often a folder that was renamed or moved in the meantime is looked for again. */
const MAX_LOOKS = 5;

/** What a new file or folder is. */
export interface NewNode {
  /** The project it goes into. */
  readonly projectId: ProjectId;
  /** The folder it goes into. */
  readonly parentId: FileNodeId;
  /** Its name there. */
  readonly name: string;
  /** Whether it is a file or a folder. */
  readonly type: FileNodeType;
}

/**
 * Adds a file or folder to a folder, on disk and in the tree, at the path the folder has at that moment: one
 * that is renamed or moved meanwhile gets it at its new path.
 *
 * @param fileNodeRepo - The tree.
 * @param added - What to add.
 * @param makeOnDisk - Makes it on disk at the path given, or answers that something is there.
 * @returns The new node; or a missing folder, a name that can not be used, or a file already there.
 * @throws {Error} On a storage failure; what was made on disk is then the caller's to remove.
 */
export async function addToFolder(
  fileNodeRepo: Pick<FileNodeRepository, 'findById' | 'add'>,
  { projectId, parentId, name, type }: NewNode,
  makeOnDisk: (path: FilePath) => Promise<Result<void, FileConflictError>>,
): Promise<Result<FileNode, DomainError>> {
  for (let look = 1; look <= MAX_LOOKS; look += 1) {
    const folder = await fileNodeRepo.findById(parentId);
    if (!folder || folder.type.value !== 'folder' || folder.projectId.value !== projectId.value) break;
    const named = pathForNewName(buildParentPath(folder.path.value), name);
    if (!named.success) return named;
    const node = new FileNode(FileNodeId.create(randomUUID()), projectId, parentId, name, type, named.value);
    const added = await fileNodeRepo.add(node, folder.path, () => makeOnDisk(node.path));
    if (added !== null) return added.success ? { success: true, value: node } : added;
  }
  return { success: false, error: new FileNodeNotFoundError(parentId.value) };
}
