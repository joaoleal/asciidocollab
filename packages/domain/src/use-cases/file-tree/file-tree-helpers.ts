import { FileNode } from '../../entities/file-node';
import { Timestamps } from '../../value-objects/common/timestamps';
import { FileNodeId } from '../../value-objects/ids/file-node-id';
import { FilePath } from '../../value-objects/files/file-path';
import { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import { FileName } from '../../value-objects/files/file-name';
import { ValidationError } from '../../errors/common/validation-error';
import { UnsupportedFileNameError } from '../../errors/file-tree/unsupported-file-name';
import { Result } from '../../types/result';

/**
 * Recursively updates the stored path of every descendant of `folderId` after the folder
 * itself has been moved or renamed.  Both the old and new prefixes must include a trailing
 * slash so that sibling names that share a common prefix are not incorrectly matched.
 */
export async function cascadePathUpdate(
  fileNodeRepo: FileNodeRepository,
  folderId: FileNodeId,
  oldPathPrefix: string,
  newPathPrefix: string,
): Promise<void> {
  const children = await fileNodeRepo.findByParentId(folderId);
  for (const child of children) {
    const newChildPath = FilePath.create(newPathPrefix + child.path.value.slice(oldPathPrefix.length));
    const updatedChild = new FileNode(
      child.id,
      child.projectId,
      child.parentId,
      child.name,
      child.type,
      newChildPath,
      new Timestamps(child.createdAt, new Date()),
    );
    await fileNodeRepo.save(updatedChild);
    if (child.type.value === 'folder') {
      await cascadePathUpdate(
        fileNodeRepo,
        child.id,
        oldPathPrefix + child.name + '/',
        newPathPrefix + child.name + '/',
      );
    }
  }
}

/**
 * Computes the path prefix for a child node given its parent's path.
 * The root folder ("/") is its own prefix; other folders append a trailing slash.
 */
export function buildParentPath(parentPathValue: string): string {
  return parentPathValue === '/' ? '/' : `${parentPathValue}/`;
}

/**
 * The path a new or renamed node gets inside a folder, once its name is known to be one a user may pick
 * ({@link FileName}). An unsupported name is an answer for the user, not a fault, so it comes back as a
 * failure instead of an exception.
 *
 * @param parentPath - The folder's path, ending in `/` (see `buildParentPath`).
 * @param name - The name the user picked.
 * @returns The node's path, or an {@link UnsupportedFileNameError} saying why the name cannot be used.
 */
export function pathForNewName(parentPath: string, name: string): Result<FilePath, UnsupportedFileNameError> {
  try {
    FileName.create(name);
    return { success: true, value: FilePath.create(`${parentPath}${name}`) };
  } catch (error) {
    if (error instanceof ValidationError) return { success: false, error: new UnsupportedFileNameError(error.message) };
    throw error;
  }
}
