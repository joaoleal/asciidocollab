import { FileNode } from '../../entities/file-node';
import { FileNodeId } from '../../value-objects/ids/file-node-id';
import { FilePath } from '../../value-objects/files/file-path';
import { ProjectId } from '../../value-objects/ids/project-id';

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
   * Saves a node that has another path than before, and gives everything below it the matching path. All of
   * that is saved or none of it, and nothing else about the nodes below changes but their time of change.
   *
   * @param fileNode - The node with its new path, name and parent.
   * @param previousPath - The path it is stored under now.
   * @returns A promise that resolves when all paths are saved.
   * @throws {Error} On a storage failure or when one of the new paths is taken; nothing is then saved.
   */
  relocate(fileNode: FileNode, previousPath: FilePath): Promise<void>;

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
   * @returns A promise that resolves when the operation completes.
   */
  delete(id: FileNodeId): Promise<void>;

  /**
   * Removes many file nodes at once, all or none of them. An id without a node is ignored.
   *
   * @param ids - The file nodes to delete; keep the list to a size one database statement can carry.
   * @returns A promise that resolves when they are gone.
   */
  deleteMany(ids: readonly FileNodeId[]): Promise<void>;
}
