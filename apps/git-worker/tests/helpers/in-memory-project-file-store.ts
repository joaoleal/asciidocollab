import { Readable } from 'stream';
import type { FileConflictError, FilePath, FilesSetAside, ProjectFileStore, ProjectId, Result, StagedFile } from '@asciidocollab/domain';

/**
 * A local, minimal in-memory `ProjectFileStore` fake for this app's tests. See
 * `in-memory-git-operation-repository.ts`'s class docs for why this app keeps its own fakes
 * rather than reusing `packages/domain/tests`'.
 */
export class InMemoryProjectFileStore implements ProjectFileStore {
  private readonly storage = new Map<string, Buffer>();

  private key(projectId: ProjectId, filePath: FilePath): string {
    return `${projectId.value}:${filePath.value}`;
  }

  async read(projectId: ProjectId, filePath: FilePath): Promise<Buffer | null> {
    return this.storage.get(this.key(projectId, filePath)) ?? null;
  }

  async write(projectId: ProjectId, filePath: FilePath, content: Buffer): Promise<void> {
    this.storage.set(this.key(projectId, filePath), content);
  }

  /** Keeps the bytes aside; placing swaps them in and remembers what was there for an undo. */
  async stage(projectId: ProjectId, filePath: FilePath, content: Buffer): Promise<StagedFile> {
    const key = this.key(projectId, filePath);
    return {
      place: async () => {
        const previous = this.storage.get(key);
        this.storage.set(key, content);
        return {
          keep: async () => undefined,
          undo: async () => {
            if (previous === undefined) this.storage.delete(key);
            else this.storage.set(key, previous);
          },
        };
      },
      discard: async () => undefined,
    };
  }

  async createExclusive(
    projectId: ProjectId,
    filePath: FilePath,
    content: Buffer,
  ): Promise<Result<void, FileConflictError>> {
    const k = this.key(projectId, filePath);
    if (this.storage.has(k)) {
      throw new Error(`test fake does not seed FileConflictError; path already occupied: ${filePath.value}`);
    }
    this.storage.set(k, content);
    return { success: true, value: undefined };
  }

  async remove(projectId: ProjectId, filePath: FilePath): Promise<void> {
    this.storage.delete(this.key(projectId, filePath));
  }

  async move(
    projectId: ProjectId,
    fromPath: FilePath,
    toPath: FilePath,
  ): Promise<Result<void, FileConflictError>> {
    const content = this.storage.get(this.key(projectId, fromPath));
    if (content !== undefined) {
      this.storage.set(this.key(projectId, toPath), content);
      this.storage.delete(this.key(projectId, fromPath));
    }
    return { success: true, value: undefined };
  }

  async mergeDirectory(): Promise<boolean> {
    throw new Error('Git puts no folder back whose rename was not saved');
  }

  async setAside(): Promise<null> {
    throw new Error('test fake does not set files aside');
  }

  async listSetAside(): Promise<readonly FilesSetAside[]> {
    return [];
  }

  async createDirectory(): Promise<void> {
    // Directories are implicit in this in-memory store; no-op.
  }

  async removeDirectory(projectId: ProjectId, directoryPath: FilePath): Promise<void> {
    const prefix = `${projectId.value}:${directoryPath.value}`;
    for (const key of this.storage.keys()) {
      if (key.startsWith(prefix)) this.storage.delete(key);
    }
  }

  async removeEmptyDirectory(projectId: ProjectId, directoryPath: FilePath): Promise<boolean> {
    // Directories are implicit: one with nothing in it does not exist.
    const own = `${projectId.value}:${directoryPath.value}`;
    return ![...this.storage.keys()].some((key) => key === own || key.startsWith(own.endsWith('/') ? own : `${own}/`));
  }

  async removeProject(projectId: ProjectId): Promise<void> {
    const prefix = `${projectId.value}:`;
    for (const key of this.storage.keys()) {
      if (key.startsWith(prefix)) this.storage.delete(key);
    }
  }

  async readStream(projectId: ProjectId, filePath: FilePath): Promise<Readable | null> {
    const content = this.storage.get(this.key(projectId, filePath));
    return content === undefined ? null : Readable.from(content);
  }
}
