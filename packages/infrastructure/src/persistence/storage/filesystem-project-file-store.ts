import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, rename, rm, rmdir, open, stat, link, unlink, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import type { Readable } from 'node:stream';
import path from 'node:path';
import type { FilesSetAside, PlacedFile, ProjectFileStore, StagedFile } from '@asciidocollab/domain';
import { ProjectId, FileNodeId, FilePath, FileConflictError, hasReservedMetadataSegment } from '@asciidocollab/domain';
import { Result } from '@asciidocollab/domain';
import { COLLAB_DIRECTORY } from './filesystem-yjs-state-store';
import { removeTree } from './remove-tree';
import { writeFileAtomically } from './write-file-atomically';

/**
 * Where the files of nodes being deleted wait, in the platform's own folder of a project: git never tracks it, no
 * listing or export reads it, and no path of a project's own leads into it. One is named `<node id>.<random id>`.
 */
const SET_ASIDE_DIRECTORY = path.join(COLLAB_DIRECTORY, 'deleted');

/** How many projects are looked through at once for files set aside. */
const LOOKS_AT_ONCE = 64;

/** Filesystem implementation of ProjectFileStore. Files are stored under storageRoot/<projectId>/. */
export class FilesystemProjectFileStore implements ProjectFileStore {
  /** Initializes the store with the root directory for all project files. */
  constructor(private readonly storageRoot: string) {}

  private projectDirectory(projectId: ProjectId): string {
    return path.resolve(this.storageRoot, projectId.value);
  }

  private resolveSafe(projectId: ProjectId, filePath: FilePath): string {
    const projectDirectory = this.projectDirectory(projectId);
    const resolved = path.resolve(projectDirectory, filePath.value.slice(1));
    if (!resolved.startsWith(projectDirectory + '/') && resolved !== projectDirectory) {
      throw new Error(`Path traversal detected: ${filePath.value}`);
    }
    // .git (working-tree metadata) and .collab (Yjs blob store) are internal siblings of the
    // tracked project tree, not project content — reject any path that resolves into either of
    // them, however the name is written (see `isReservedMetadataName`).
    const relative = path.relative(projectDirectory, resolved);
    if (hasReservedMetadataSegment(relative)) {
      throw new Error(`Path traversal detected: ${filePath.value}`);
    }
    return resolved;
  }

  /** Reads and returns the file bytes, or null if the file does not exist. */
  async read(projectId: ProjectId, filePath: FilePath): Promise<Buffer | null> {
    const absPath = this.resolveSafe(projectId, filePath);
    try {
      return await readFile(absPath);
    } catch (error: unknown) {
      if (isNoSuchFile(error)) return null;
      throw error;
    }
  }

  /** Atomically overwrites the file at filePath, creating intermediate directories as needed. */
  async write(projectId: ProjectId, filePath: FilePath, content: Buffer): Promise<void> {
    const absPath = this.resolveSafe(projectId, filePath);
    await mkdir(path.dirname(absPath), { recursive: true });
    await writeFileAtomically(absPath, content);
  }

  /**
   * Writes the bytes to a uniquely named temp file beside the target, as `write` does, without renaming it
   * yet. Placing hard-links the current file to a uniquely named backup, then renames the temp file over
   * it, so the target always holds whole bytes; an undo renames the backup back.
   *
   * @param projectId - The project that owns the file.
   * @param filePath - The file's path within the project.
   * @param content - The new bytes.
   * @returns The staged bytes.
   * @throws {Error} On a path outside the project or a storage failure; the temp file is then removed.
   */
  async stage(projectId: ProjectId, filePath: FilePath, content: Buffer): Promise<StagedFile> {
    const absPath = this.resolveSafe(projectId, filePath);
    const temporaryPath = `${absPath}.${randomUUID()}.tmp`;
    await mkdir(path.dirname(absPath), { recursive: true });
    try {
      await writeFile(temporaryPath, content);
    } catch (error) {
      await rm(temporaryPath, { force: true });
      throw error;
    }
    return {
      place: () => placeStaged(absPath, temporaryPath),
      discard: () => rm(temporaryPath, { force: true }),
    };
  }

  /** Creates the file only if it does not yet exist, returning FileConflictError if it is already present. */
  async createExclusive(projectId: ProjectId, filePath: FilePath, content: Buffer): Promise<Result<void, FileConflictError>> {
    const absPath = this.resolveSafe(projectId, filePath);
    await mkdir(path.dirname(absPath), { recursive: true });
    let fh;
    try {
      fh = await open(absPath, 'wx');
      await fh.writeFile(content);
      return { success: true, value: undefined };
    } catch (error: unknown) {
      if (isEexist(error)) {
        return { success: false, error: new FileConflictError(`File already exists at ${filePath.value}`) };
      }
      throw error;
    } finally {
      await fh?.close();
    }
  }

  /**
   * Deletes the file. Nothing happens when there is none, also when a folder has its name: a git change can
   * put one there before the file's removal is taken over.
   */
  async remove(projectId: ProjectId, filePath: FilePath): Promise<void> {
    const absPath = this.resolveSafe(projectId, filePath);
    try {
      await rm(absPath, { force: true });
    } catch (error: unknown) {
      if (!isNoSuchFile(error) && !isDirectory(error)) throw error;
    }
  }

  /** Moves a file or directory to toPath; returns FileConflictError if toPath already exists. */
  async move(projectId: ProjectId, fromPath: FilePath, toPath: FilePath): Promise<Result<void, FileConflictError>> {
    const absFrom = this.resolveSafe(projectId, fromPath);
    const absTo = this.resolveSafe(projectId, toPath);

    await mkdir(path.dirname(absTo), { recursive: true });

    // Determine if the source is a directory to choose the appropriate move strategy.
    const sourceStat = await stat(absFrom);

    if (sourceStat.isDirectory()) {
      // For directories, use stat + rename.
      // A narrow TOCTOU window remains but is acceptable: directory conflicts
      // are protected at the DB layer (FileNode path uniqueness).
      try {
        await stat(absTo);
        return { success: false, error: new FileConflictError(`File already exists at ${toPath.value}`) };
      } catch (error: unknown) {
        if (!isEnoent(error)) throw error;
      }
      await rename(absFrom, absTo);
    } else {
      // For regular files, use link(2) + unlink(2).
      // link(2) is atomic: fails with EEXIST if the destination already exists,
      // eliminating the TOCTOU race that existed with stat → rename.
      try {
        await link(absFrom, absTo);
      } catch (error: unknown) {
        if (isEexist(error)) {
          return { success: false, error: new FileConflictError(`File already exists at ${toPath.value}`) };
        }
        throw error;
      }
      await unlink(absFrom);
    }

    return { success: true, value: undefined };
  }

  /**
   * Moves a directory with one rename where nothing is in the way, and otherwise its entries one by one.
   *
   * @param projectId - The project that owns both.
   * @param fromPath - The directory to empty and remove.
   * @param intoPath - Where its content goes.
   * @returns True when all of it is there; false when something stayed at the old path.
   * @throws {Error} On a path outside the project or a storage failure.
   */
  async mergeDirectory(projectId: ProjectId, fromPath: FilePath, intoPath: FilePath): Promise<boolean> {
    const into = this.resolveSafe(projectId, intoPath);
    await mkdir(path.dirname(into), { recursive: true });
    return mergeInto(this.resolveSafe(projectId, fromPath), into);
  }

  /**
   * Renames it into the platform's own folder of the project, which is on the same volume.
   *
   * @param projectId - The project that owns it.
   * @param fileNodeId - Its node, which goes into the new name.
   * @param filePath - Where it is.
   * @returns What was set aside, or null when there is nothing.
   * @throws {Error} On a path outside the project or a storage failure.
   */
  async setAside(projectId: ProjectId, fileNodeId: FileNodeId, filePath: FilePath): Promise<FilesSetAside | null> {
    const absPath = this.resolveSafe(projectId, filePath);
    if (!(await isThere(absPath))) return null;
    const directory = path.join(this.projectDirectory(projectId), SET_ASIDE_DIRECTORY);
    await mkdir(directory, { recursive: true });
    const name = `${fileNodeId.value}.${randomUUID()}`;
    await rename(absPath, path.join(directory, name));
    return this.filesSetAside(projectId, fileNodeId, path.join(directory, name));
  }

  /**
   * Looks into the platform's own folder of every project. Whatever has no name that `setAside` gives is left out.
   *
   * @returns All that is set aside.
   * @throws {Error} When a folder can not be read.
   */
  async listSetAside(): Promise<readonly FilesSetAside[]> {
    const names = await namesIn(this.storageRoot);
    const projects = names.filter((name) => UUID.test(name));
    const found: FilesSetAside[] = [];
    for (let start = 0; start < projects.length; start += LOOKS_AT_ONCE) {
      const looks = projects.slice(start, start + LOOKS_AT_ONCE).map(async (project) => {
        const directory = path.join(this.storageRoot, project, SET_ASIDE_DIRECTORY);
        for (const name of await namesIn(directory)) {
          const [node, random, ...rest] = name.split('.');
          if (!UUID.test(node) || !UUID.test(random ?? '') || rest.length > 0) continue;
          found.push(this.filesSetAside(ProjectId.create(project), FileNodeId.create(node), path.join(directory, name)));
        }
      });
      await Promise.all(looks);
    }
    return found;
  }

  private filesSetAside(projectId: ProjectId, fileNodeId: FileNodeId, absAside: string): FilesSetAside {
    return {
      projectId,
      fileNodeId,
      putBack: async (filePath) => {
        const target = this.resolveSafe(projectId, filePath);
        if (!(await isThere(absAside))) return;
        await mkdir(path.dirname(target), { recursive: true });
        const entry = await lstat(absAside);
        const isAllBack = await (entry.isDirectory() ? mergeInto(absAside, target) : linkInto(absAside, target));
        if (!isAllBack) await removeTree(absAside);
      },
      discard: () => removeTree(absAside),
    };
  }

  /** Creates the directory and all intermediate directories; no-op if it already exists. */
  async createDirectory(projectId: ProjectId, directoryPath: FilePath): Promise<void> {
    const absPath = this.resolveSafe(projectId, directoryPath);
    await mkdir(absPath, { recursive: true });
  }

  /** Recursively removes the directory and all its contents. */
  async removeDirectory(projectId: ProjectId, directoryPath: FilePath): Promise<void> {
    const absPath = this.resolveSafe(projectId, directoryPath);
    await removeTree(absPath);
  }

  /**
   * Removes the directory with a plain `rmdir`, which the system refuses for one that holds anything. The
   * project's own takes its state folder along, when that is empty too.
   *
   * @param projectId - The project that owns the directory.
   * @param directoryPath - The directory's path within the project.
   * @returns True when it is gone; false when it is not empty or not a directory.
   * @throws {Error} On a path outside the project's content or a storage failure.
   */
  async removeEmptyDirectory(projectId: ProjectId, directoryPath: FilePath): Promise<boolean> {
    const absPath = this.resolveSafe(projectId, directoryPath);
    if (absPath === this.projectDirectory(projectId)) {
      for (const own of [SET_ASIDE_DIRECTORY, COLLAB_DIRECTORY]) await removeIfEmpty(path.join(absPath, own));
    }
    return removeIfEmpty(absPath);
  }

  /** Removes the entire project directory tree, called on project deletion. */
  async removeProject(projectId: ProjectId): Promise<void> {
    const projectDirectory = this.projectDirectory(projectId);
    await removeTree(projectDirectory);
  }

  /** Returns a readable stream for the file, or null if the file does not exist. */
  async readStream(projectId: ProjectId, filePath: FilePath): Promise<Readable | null> {
    const absPath = this.resolveSafe(projectId, filePath);
    try {
      await stat(absPath);
      return createReadStream(absPath);
    } catch (error: unknown) {
      if (isNoSuchFile(error)) return null;
      throw error;
    }
  }
}

function hasCode(error: unknown): error is { code: string } {
  return typeof error === 'object' && error !== null && 'code' in error && typeof Reflect.get(error, 'code') === 'string';
}

function isEnoent(error: unknown): boolean {
  return hasCode(error) && error.code === 'ENOENT';
}

/** Whether there is nothing at a path, also because a folder on the way to it is a file. */
function isNoSuchFile(error: unknown): boolean {
  return isEnoent(error) || (hasCode(error) && error.code === 'ENOTDIR');
}

/** Whether `rm` was refused because a directory is at the path of a file. */
function isDirectory(error: unknown): boolean {
  return hasCode(error) && error.code === 'ERR_FS_EISDIR';
}

/** Removes a directory unless it holds anything; false when it stays. */
async function removeIfEmpty(directory: string): Promise<boolean> {
  try {
    await rmdir(directory);
    return true;
  } catch (error: unknown) {
    if (isEnoent(error)) return true;
    if (isNotEmpty(error)) return false;
    throw error;
  }
}

/** Moves a directory into the place of another; whether nothing of it is left. */
async function mergeInto(from: string, into: string): Promise<boolean> {
  try {
    await rename(from, into);
    return true;
  } catch (error: unknown) {
    if (!isNotEmpty(error)) throw error;
  }
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const [source, target] = [path.join(from, entry.name), path.join(into, entry.name)];
    if (entry.isDirectory()) {
      await mergeInto(source, target);
      continue;
    }
    await linkInto(source, target);
  }
  return removeIfEmpty(from);
}

/** Moves a file to a path; false, with the file where it was, when something is there, or a file where its folder was. */
async function linkInto(source: string, target: string): Promise<boolean> {
  try {
    await link(source, target);
  } catch (error: unknown) {
    if (isNotEmpty(error)) return false;
    throw error;
  }
  await unlink(source);
  return true;
}

/** Whether anything is at a path. */
async function isThere(absPath: string): Promise<boolean> {
  try {
    await lstat(absPath);
    return true;
  } catch (error: unknown) {
    if (isNoSuchFile(error)) return false;
    throw error;
  }
}

/** The names in a directory; none when there is no such directory. */
async function namesIn(directory: string): Promise<string[]> {
  try {
    return await readdir(directory);
  } catch (error: unknown) {
    if (isNoSuchFile(error)) return [];
    throw error;
  }
}

/** An id as the platform makes them. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function isEexist(error: unknown): boolean {
  return hasCode(error) && error.code === 'EEXIST';
}

/** Whether `rmdir` was refused because of what is there: a directory with entries, or a file. */
function isNotEmpty(error: unknown): boolean {
  // POSIX lets a system say EEXIST for ENOTEMPTY.
  return hasCode(error) && ['ENOTEMPTY', 'EEXIST', 'ENOTDIR'].includes(error.code);
}

/**
 * Renames staged bytes over a file, keeping the file's previous bytes under a hard link so that an undo can
 * rename them back in one step. The link is named like a temp file, which git never tracks. A failure leaves the file as it was and removes the temp file and the link.
 *
 * @param absPath - The file.
 * @param temporaryPath - The staged bytes beside it.
 * @returns The placed bytes.
 * @throws {Error} On a storage failure.
 */
async function placeStaged(absPath: string, temporaryPath: string): Promise<PlacedFile> {
  // Ends in `.tmp`, like the staged bytes, so git's platform exclusions keep a backup that outlives a failed
  // drop or a crash out of every status, stage and commit; a user's own `*.old` files stay theirs.
  const backupPath = `${absPath}.${randomUUID()}.old.tmp`;
  let hadFile = true;
  try {
    try {
      await link(absPath, backupPath);
    } catch (error) {
      if (!isEnoent(error)) throw error;
      hadFile = false;
    }
    await rename(temporaryPath, absPath);
  } catch (error) {
    await rm(temporaryPath, { force: true });
    await rm(backupPath, { force: true });
    throw error;
  }
  return {
    keep: () => rm(backupPath, { force: true }),
    undo: () => (hadFile ? rename(backupPath, absPath) : rm(absPath, { force: true })),
  };
}
