import { FileNode } from '../../../src/entities/file-node';
import { FileNodeId } from '../../../src/value-objects/ids/file-node-id';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { FilePath } from '../../../src/value-objects/files/file-path';
import { Timestamps } from '../../../src/value-objects/common/timestamps';
import { FileConflictError } from '../../../src/errors/file-tree/file-conflict';
import { Result } from '../../../src/types/result';
import { FileNodeRepository } from '../../../src/ports/file-tree/file-node.repository';

/** In-memory implementation of FileNodeRepository for use in tests. */
export class InMemoryFileNodeRepository implements FileNodeRepository {
  private readonly storage = new Map<string, FileNode>();

  /** Returns the file node with the given ID, or null if not found. */
  async findById(id: FileNodeId): Promise<FileNode | null> {
    return this.storage.get(id.value) ?? null;
  }

  /** Returns all file nodes that are direct children of the given parent node. */
  async findByParentId(parentId: FileNodeId): Promise<FileNode[]> {
    return [...this.storage.values()].filter(
      (node) => node.parentId?.value === parentId.value,
    );
  }

  /** Returns all file nodes belonging to the given project. */
  async findByProjectId(projectId: ProjectId): Promise<FileNode[]> {
    return [...this.storage.values()].filter(
      (node) => node.projectId.value === projectId.value,
    );
  }

  /**
   * Stores a file node in memory.
   *
   * Mirrors the database @@unique([projectId, path]) constraint: throws if a
   * different node in the same project already occupies the same path.
   */
  async save(fileNode: FileNode): Promise<void> {
    const existing = this.storage.get(fileNode.id.value);
    if (!existing) {
      for (const node of this.storage.values()) {
        if (
          node.projectId.value === fileNode.projectId.value &&
          node.path.value === fileNode.path.value &&
          node.id.value !== fileNode.id.value
        ) {
          throw new Error(
            `FileNode path '${fileNode.path.value}' already exists in project ${fileNode.projectId.value}`,
          );
        }
      }
    }
    this.storage.set(fileNode.id.value, fileNode);
  }

  /** Adds a node to its folder when that is where the caller saw it. */
  async add(
    fileNode: FileNode,
    folderPath: FilePath,
    makeOnDisk: () => Promise<Result<void, FileConflictError>>,
  ): Promise<Result<void, FileConflictError> | null> {
    const folder = fileNode.parentId && this.storage.get(fileNode.parentId.value);
    if (!folder?.path.equals(folderPath)) return null;
    const made = await makeOnDisk();
    if (made.success) await this.save(fileNode);
    return made;
  }

  /** Runs work with the node's path. */
  async whileInPlace<T>(id: FileNodeId, work: (path: FilePath) => Promise<T>): Promise<{ readonly value: T } | null> {
    const node = this.storage.get(id.value);
    return node ? { value: await work(node.path) } : null;
  }

  /** Stores a node at its new path and gives everything below it the matching one, or changes nothing. */
  async relocate(
    fileNode: FileNode,
    previousPath: FilePath,
    moveFiles: (newPaths: readonly FilePath[]) => Promise<Result<void, FileConflictError>>,
  ): Promise<Result<void, FileConflictError> | null> {
    if (!this.storage.get(fileNode.id.value)?.path.equals(previousPath)) return null;
    const below = fileNode.type.value === 'folder' ? `${previousPath.value}/` : null;
    const moved = [...this.storage.values()]
      .filter((node) => below !== null && node.projectId.value === fileNode.projectId.value && node.path.value.startsWith(below))
      .map((node) => new FileNode(
        node.id,
        node.projectId,
        node.parentId,
        node.name,
        node.type,
        FilePath.create(fileNode.path.value + node.path.value.slice(previousPath.value.length)),
        new Timestamps(node.createdAt, fileNode.updatedAt),
      ));
    const relocated = [fileNode, ...moved];
    const isTaken = relocated.some(({ id, projectId, path }) =>
      [...this.storage.values()].some((other) => !other.id.equals(id) && other.projectId.equals(projectId) && other.path.equals(path) && !relocated.some((node) => node.id.equals(other.id))));
    if (isTaken) return { success: false, error: new FileConflictError(`File already exists at ${fileNode.path.value}`) };
    const files = await moveFiles(relocated.filter((node) => node.type.value === 'file').map((node) => node.path));
    if (!files.success) return files;
    for (const node of relocated) this.storage.set(node.id.value, node);
    return files;
  }

  /** Moves the file node to a new parent by rebuilding it with an updated parent ID and timestamp. */
  async move(id: FileNodeId, newParentId: FileNodeId): Promise<void> {
    const node = this.storage.get(id.value);
    if (node) {
      const moved = new FileNode(
        node.id,
        node.projectId,
        newParentId,
        node.name,
        node.type,
        node.path,
        new Timestamps(node.createdAt, new Date()),
      );
      this.storage.set(id.value, moved);
    }
  }

  /** Removes the file node with the given ID from memory. */
  async delete(id: FileNodeId): Promise<void> {
    this.storage.delete(id.value);
  }

  /** Removes a node with all that is named, or nothing when another node is in it or one is not. */
  async deleteWithFiles(id: FileNodeId, ids: readonly FileNodeId[], takeAway: (path: FilePath) => Promise<void>): Promise<boolean> {
    const named = new Set(ids.map(({ value }) => value));
    const isIn = (node: FileNode) => node.parentId !== null && named.has(node.parentId.value);
    const top = this.storage.get(id.value);
    const nodes = [...this.storage.values()].filter((node) => node !== top && (named.has(node.id.value) || isIn(node)));
    if (!top || nodes.some((node) => !named.has(node.id.value) || !isIn(node))) return false;
    await takeAway(top.path);
    for (const node of [top, ...nodes]) this.storage.delete(node.id.value);
    return true;
  }
}
