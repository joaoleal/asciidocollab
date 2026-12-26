import { Readable } from 'stream';
import { FilesSetAside, ProjectFileStore, StagedFile } from '../../../src/ports/storage/project-file-store';
import { FileNodeId } from '../../../src/value-objects/ids/file-node-id';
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

  /** Where a project has files, in alphabetical order. */
  pathsOf(projectId: ProjectId): string[] {
    const prefix = this.key(projectId, FilePath.create('/')).slice(0, -1);
    return [...this.storage.keys()].filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length)).toSorted();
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

  async mergeDirectory(projectId: ProjectId, fromPath: FilePath, intoPath: FilePath): Promise<boolean> {
    const from = `${this.key(projectId, fromPath)}/`;
    let isAllThere = true;
    for (const [key, content] of this.storage) {
      if (!key.startsWith(from)) continue;
      const target = `${this.key(projectId, intoPath)}/${key.slice(from.length)}`;
      if (this.storage.has(target)) {
        isAllThere = false;
        continue;
      }
      this.storage.set(target, content);
      this.storage.delete(key);
    }
    return isAllThere;
  }

  /** Files set aside, each with what was stored under its node's path, by what followed that. */
  private readonly aside = new Set<{ readonly files: FilesSetAside; readonly stored: Map<string, Buffer> }>();

  async setAside(projectId: ProjectId, fileNodeId: FileNodeId, filePath: FilePath): Promise<FilesSetAside | null> {
    const from = this.key(projectId, filePath);
    const stored = new Map<string, Buffer>();
    for (const [key, content] of this.storage) {
      if (key !== from && !key.startsWith(`${from}/`)) continue;
      stored.set(key.slice(from.length), content);
      this.storage.delete(key);
    }
    if (stored.size === 0) return null;
    const files: FilesSetAside = {
      projectId,
      fileNodeId,
      putBack: async (target) => {
        for (const [rest, content] of stored) {
          const key = this.key(projectId, target) + rest;
          if (!this.storage.has(key)) this.storage.set(key, content);
        }
        this.aside.delete(entry);
      },
      discard: async () => {
        this.aside.delete(entry);
      },
    };
    const entry = { files, stored };
    this.aside.add(entry);
    return files;
  }

  async listSetAside(): Promise<readonly FilesSetAside[]> {
    return [...this.aside].map(({ files }) => files);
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
