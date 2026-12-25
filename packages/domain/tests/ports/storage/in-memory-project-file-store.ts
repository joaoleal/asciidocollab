import { Readable } from 'stream';
import { ProjectFileStore, StagedFile } from '../../../src/ports/storage/project-file-store';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { FilePath } from '../../../src/value-objects/files/file-path';
import { FileConflictError } from '../../../src/errors/file-tree/file-conflict';
import { Result } from '../../../src/types/result';

/** In-memory implementation of ProjectFileStore for domain unit tests. */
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

  async createExclusive(projectId: ProjectId, filePath: FilePath, content: Buffer): Promise<Result<void, FileConflictError>> {
    const k = this.key(projectId, filePath);
    if (this.storage.has(k)) {
      return { success: false, error: new FileConflictError(`File already exists at ${filePath.value}`) };
    }
    this.storage.set(k, content);
    return { success: true, value: undefined };
  }

  async remove(projectId: ProjectId, filePath: FilePath): Promise<void> {
    this.storage.delete(this.key(projectId, filePath));
  }

  async move(projectId: ProjectId, fromPath: FilePath, toPath: FilePath): Promise<Result<void, FileConflictError>> {
    const fromKey = this.key(projectId, fromPath);
    const toKey = this.key(projectId, toPath);
    if (this.storage.has(toKey)) {
      return { success: false, error: new FileConflictError(`File already exists at ${toPath.value}`) };
    }
    // A folder is what is stored under its path, and moves with all of it.
    for (const [key, content] of this.storage) {
      if (key !== fromKey && !key.startsWith(`${fromKey}/`)) continue;
      this.storage.set(toKey + key.slice(fromKey.length), content);
      this.storage.delete(key);
    }
    return { success: true, value: undefined };
  }

  async createDirectory(_projectId: ProjectId, _directoryPath: FilePath): Promise<void> {
    // Directories are implicit in the in-memory store; no-op.
  }

  async removeDirectory(projectId: ProjectId, directoryPath: FilePath): Promise<void> {
    const prefix = `${projectId.value}:${directoryPath.value}`;
    for (const key of this.storage.keys()) {
      if (key.startsWith(prefix)) {
        this.storage.delete(key);
      }
    }
  }

  async removeEmptyDirectory(projectId: ProjectId, directoryPath: FilePath): Promise<boolean> {
    // Directories are implicit: one with nothing in it does not exist.
    const own = this.key(projectId, directoryPath);
    return ![...this.storage.keys()].some((key) => key === own || key.startsWith(own.endsWith('/') ? own : `${own}/`));
  }

  async removeProject(projectId: ProjectId): Promise<void> {
    const prefix = `${projectId.value}:`;
    for (const key of this.storage.keys()) {
      if (key.startsWith(prefix)) {
        this.storage.delete(key);
      }
    }
  }

  async readStream(projectId: ProjectId, filePath: FilePath): Promise<Readable | null> {
    const content = this.storage.get(this.key(projectId, filePath));
    if (content === undefined) return null;
    return Readable.from(content);
  }
}
