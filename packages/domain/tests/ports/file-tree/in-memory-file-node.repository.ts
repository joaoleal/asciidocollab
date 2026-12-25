import { FileNode } from '../../../src/entities/file-node';
import { FileNodeId } from '../../../src/value-objects/ids/file-node-id';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { FilePath } from '../../../src/value-objects/files/file-path';
import { Timestamps } from '../../../src/value-objects/common/timestamps';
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

  /** Stores a node at its new path and gives everything below it the matching one, or changes nothing. */
  async relocate(fileNode: FileNode, previousPath: FilePath): Promise<void> {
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
    await this.save(fileNode);
    for (const node of moved) this.storage.set(node.id.value, node);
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

  /** Removes every one of the given ids from memory. */
  async deleteMany(ids: readonly FileNodeId[]): Promise<void> {
    for (const id of ids) this.storage.delete(id.value);
  }
}
