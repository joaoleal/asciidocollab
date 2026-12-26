import { FileNode } from '../../entities/file-node';
import { FileNodeId } from '../../value-objects/ids/file-node-id';
import { FilePath } from '../../value-objects/files/file-path';
import { ProjectId } from '../../value-objects/ids/project-id';
import { FileConflictError } from '../../errors/file-tree/file-conflict';
import { Result } from '../../types/result';

/**
 * Repository interface for managing FileNode persistence.
 * Handles storage and retrieval of file/folder tree nodes within projects.
 */
export interface FileNodeRepository {
  /**
   * Finds a file node by its unique identifier.
   * 
   * @param id - The unique identifier of the file node.
   * @returns The file node if found, null otherwise.
   */
  findById(id: FileNodeId): Promise<FileNode | null>;

  /**
   * Finds all direct children of a given parent file node.
   * 
   * @param parentId - The unique identifier of the parent file node.
   * @returns An array of child file nodes.
   */
  findByParentId(parentId: FileNodeId): Promise<FileNode[]>;

  /**
   * Finds all file nodes belonging to a given project.
   * 
   * @param projectId - The unique identifier of the project.
   * @returns An array of file nodes in the project.
   */
  findByProjectId(projectId: ProjectId): Promise<FileNode[]>;

  /**
   * Persists a file node entity (create or update).
   * 
   * @param fileNode - The file node entity to save.
   * @returns A promise that resolves when the operation completes.
   */
  save(fileNode: FileNode): Promise<void>;

  /**
   * Adds a new node to a folder and has it made on disk, both while the folder stays where it is.
   *
   * @param fileNode - The new node.
   * @param folderPath - Where the caller saw the folder it goes into.
   * @param makeOnDisk - Makes the file or folder on disk, or answers that something is there; it only touches the disk.
   * @returns Nothing once it is there; that its place is taken, with nothing added; or null, with nothing
   *   done, when the folder is gone or elsewhere by now.
   * @throws {Error} Whatever `makeOnDisk` throws, or a storage failure before or after it; the node is then not
   *   added, and what was made on disk is the caller's to remove.
   */
  add(
    fileNode: FileNode,
    folderPath: FilePath,
    makeOnDisk: () => Promise<Result<void, FileConflictError>>,
  ): Promise<Result<void, FileConflictError> | null>;

  /**
   * Runs work on a node's files while the node stays where it is: until the work is over it can not be
   * renamed, moved or deleted, nor can a folder it is in be renamed or moved, by any process. Whoever writes a
   * file by its path writes it in here, as a path looked up before can be another file's or nobody's by the time
   * of the write. When such a change is under way, the work begins after it, with the new path.
   *
   * The work only touches the disk. A change of the tree made in it would wait for the work itself.
   *
   * @param id - The file or folder to keep where it is.
   * @param work - What to do; given the path the node has meanwhile.
   * @param waitMs - How long to wait for a change under way, in ms; left out, longer than one should take.
   * @returns What the work returned; null, without running it, when there is no such node.
   * @throws {Error} Whatever the work throws; or a storage failure, before the work or after it, in which case
   *   the node may have changed its place before the work was over.
   */
  whileInPlace<T>(id: FileNodeId, work: (path: FilePath) => Promise<T>, waitMs?: number): Promise<{ readonly value: T } | null>;

  /**
   * Gives a node another path, everything below it the matching one, and has their files moved. All of that
   * happens or none of it, and nothing else about the nodes below changes but their time of change. No work of
   * {@link whileInPlace} on any of these nodes runs from before the files are moved until all is saved.
   *
   * @param fileNode - The node with its new path, name and parent.
   * @param previousPath - The path it is stored under now.
   * @param moveFiles - Moves the files on disk, or answers that their place is taken. It is given the new path of
   *   every file that moves, the node's own if it is one, and runs last, once the new paths are known to be free. When saving fails after it, the files are the caller's to put back.
   * @returns Nothing once all paths are saved; that the place is taken; or null when the node or the folder it goes
   *   into is no longer where the caller saw it. Nothing is saved in the last two.
   * @throws {Error} On a storage failure; nothing is then saved.
   */
  relocate(
    fileNode: FileNode,
    previousPath: FilePath,
    moveFiles: (newPaths: readonly FilePath[]) => Promise<Result<void, FileConflictError>>,
  ): Promise<Result<void, FileConflictError> | null>;

  /**
   * Moves a file node to a new parent.
   * 
   * @param id - The unique identifier of the file node to move.
   * @param newParentId - The unique identifier of the new parent file node.
   * @returns A promise that resolves when the operation completes.
   */
  move(id: FileNodeId, newParentId: FileNodeId): Promise<void>;

  /**
   * Removes a file node by its unique identifier.
   * 
   * @param id - The unique identifier of the file node to delete.
   * @returns A promise that resolves when it is deleted, or when there was no such node.
   */
  delete(id: FileNodeId): Promise<void>;

  /**
   * Removes a file, or a folder with everything in it, all or nothing. No work of {@link whileInPlace} on any of
   * it, and no change of place of a folder above it, runs meanwhile.
   *
   * @param id - The file or folder.
   * @param ids - The node itself and all that is below it. An id without a node is ignored.
   * @param takeAway - Takes its file or directory out of the way; given where it is, and run last. When saving
   *   fails after it, that is the caller's to put back.
   * @returns True once it is deleted; false, with nothing done, when it does not hold just these any more, or is gone.
   * @throws {Error} Whatever `takeAway` throws, or a storage failure; the node is then still there.
   */
  deleteWithFiles(id: FileNodeId, ids: readonly FileNodeId[], takeAway: (path: FilePath) => Promise<void>): Promise<boolean>;
}
