import { FileNode, FilePath } from '@asciidocollab/domain';
import type { FileConflictError, FileNodeId, FileNodeRepository, ProjectId, Result } from '@asciidocollab/domain';

/**
 * A local, minimal in-memory `FileNodeRepository` fake for this app's tests. See
 * `in-memory-git-operation-repository.ts`'s class docs for why this app keeps its own fakes
 * rather than reusing `packages/domain/tests`'.
 */
export class InMemoryFileNodeRepository implements FileNodeRepository {
  private readonly storage = new Map<string, FileNode>();

  async findById(id: FileNodeId): Promise<FileNode | null> {
    return this.storage.get(id.value) ?? null;
  }

  async findByParentId(parentId: FileNodeId): Promise<FileNode[]> {
    return [...this.storage.values()].filter((node) => node.parentId?.value === parentId.value);
  }

  async findByProjectId(projectId: ProjectId): Promise<FileNode[]> {
    return [...this.storage.values()].filter((node) => node.projectId.value === projectId.value);
  }

  async save(fileNode: FileNode): Promise<void> {
    this.storage.set(fileNode.id.value, fileNode);
  }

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

  async whileInPlace<T>(id: FileNodeId, work: (path: FilePath) => Promise<T>): Promise<{ readonly value: T } | null> {
    const node = this.storage.get(id.value);
    return node ? { value: await work(node.path) } : null;
  }

  async relocate(
    fileNode: FileNode,
    previousPath: FilePath,
    moveFiles: (newPaths: readonly FilePath[]) => Promise<Result<void, FileConflictError>>,
  ): Promise<Result<void, FileConflictError>> {
    const below = fileNode.type.value === 'folder' ? `${previousPath.value}/` : null;
    const relocated = [...this.storage.values()]
      .filter((node) => below !== null && node.projectId.equals(fileNode.projectId) && node.path.value.startsWith(below))
      .map((node) => {
        const path = FilePath.create(fileNode.path.value + node.path.value.slice(previousPath.value.length));
        return new FileNode(node.id, node.projectId, node.parentId, node.name, node.type, path, node.timestamps);
      });
    relocated.push(fileNode);
    const moved = await moveFiles(relocated.filter((node) => node.type.value === 'file').map((node) => node.path));
    if (moved.success) for (const node of relocated) this.storage.set(node.id.value, node);
    return moved;
  }

  async move(id: FileNodeId, newParentId: FileNodeId): Promise<void> {
    const node = this.storage.get(id.value);
    if (!node) return;
    this.storage.set(
      id.value,
      new FileNode(node.id, node.projectId, newParentId, node.name, node.type, node.path, node.timestamps),
    );
  }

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
