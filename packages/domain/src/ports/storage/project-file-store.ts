import type { Readable } from 'stream';
import { FileNodeId } from '../../value-objects/ids/file-node-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import { FilePath } from '../../value-objects/files/file-path';
import { FileConflictError } from '../../errors/file-tree/file-conflict';
import { Result } from '../../types/result';

/**
 * New bytes for one file, written beside it but not yet in its place, so that a writer can decide whether
 * they land after the expensive part of the write is done.
 */
export interface StagedFile {
  /**
   * Puts the bytes in the file's place in one step, keeping what was there so that it can be put back.
   *
   * @returns The placed bytes, to keep or to undo.
   * @throws {Error} On a storage failure; the file is then as it was and nothing staged is left behind.
   */
  place(): Promise<PlacedFile>;
  /**
   * Removes the staged bytes without placing them; the file is as it was.
   *
   * @returns Resolves once removed.
   * @throws {Error} Only on a storage failure.
   */
  discard(): Promise<void>;
}

/** Bytes just put in a file's place, whose predecessor is still kept until the writer decides. */
export interface PlacedFile {
  /**
   * Drops the predecessor: the new bytes stay.
   *
   * @returns Resolves once dropped.
   * @throws {Error} Only on a storage failure; the new bytes stay either way.
   */
  keep(): Promise<void>;
  /**
   * Puts the predecessor back in one step, or removes the file when there was none.
   *
   * @returns Resolves once the file is as it was before `place`.
   * @throws {Error} Only on a storage failure.
   */
  undo(): Promise<void>;
}

/**
 * The file or directory of a node that is being deleted, out of the project's tree but not gone. It outlives the
 * process that put it there, and says whose it is.
 */
export interface FilesSetAside {
  /** The project they were taken from. */
  readonly projectId: ProjectId;
  /** The node they belong to, or did. */
  readonly fileNodeId: FileNodeId;
  /**
   * Puts them back in the tree. What is there by now was written after they were taken away: that stays, and
   * its predecessor goes. Nothing happens when somebody else has settled them already.
   *
   * @param filePath - Where the node is now.
   * @returns Resolves once they are back.
   * @throws {Error} On a storage failure; what is not back is still set aside.
   */
  putBack(filePath: FilePath): Promise<void>;
  /**
   * Removes them for good.
   *
   * @returns Resolves once they are gone.
   * @throws {Error} On a storage failure; what is left is still set aside.
   */
  discard(): Promise<void>;
}

/** Port for reading and writing user-visible project files on the filesystem. */
export interface ProjectFileStore {
  /**
   * Returns file bytes, or null if the file does not exist.
   *
   * @param projectId - The project that owns the file.
   * @param filePath - The absolute path of the file within the project.
   * @returns The file contents, or null if not found.
   */
  read(projectId: ProjectId, filePath: FilePath): Promise<Buffer | null>;

  /**
   * Atomically overwrites the file at filePath. Creates intermediate directories.
   *
   * @param projectId - The project that owns the file.
   * @param filePath - The absolute path of the file within the project.
   * @param content - The new content to write.
   * @returns A promise that resolves when the write is complete.
   */
  write(projectId: ProjectId, filePath: FilePath, content: Buffer): Promise<void>;

  /**
   * Writes new bytes for the file beside it, to be put in place later in one step. Creates intermediate
   * directories.
   *
   * @param projectId - The project that owns the file.
   * @param filePath - The absolute path of the file within the project.
   * @param content - The new content.
   * @returns The staged bytes, to place or to discard.
   * @throws {Error} On a storage failure; nothing staged is then left behind.
   */
  stage(projectId: ProjectId, filePath: FilePath, content: Buffer): Promise<StagedFile>;

  /**
   * Creates the file only if it does not yet exist. Returns FileConflictError if taken.
   *
   * @param projectId - The project that owns the file.
   * @param filePath - The absolute path of the file within the project.
   * @param content - The initial content to write.
   * @returns A successful result, or a FileConflictError if the path is already occupied.
   */
  createExclusive(projectId: ProjectId, filePath: FilePath, content: Buffer): Promise<Result<void, FileConflictError>>;

  /**
   * Deletes the file. No-op if the file does not exist, or a folder has its name.
   *
   * @param projectId - The project that owns the file.
   * @param filePath - The absolute path of the file within the project.
   * @returns A promise that resolves when the removal is complete.
   * @throws {Error} On a path outside the project's content or a storage failure; the file may still be there.
   */
  remove(projectId: ProjectId, filePath: FilePath): Promise<void>;

  /**
   * Moves or renames a file. Returns FileConflictError if a file already exists at toPath.
   *
   * @param projectId - The project that owns the file.
   * @param fromPath - The current absolute path of the file.
   * @param toPath - The destination absolute path.
   * @returns A successful result, or a FileConflictError if toPath is already occupied.
   */
  move(projectId: ProjectId, fromPath: FilePath, toPath: FilePath): Promise<Result<void, FileConflictError>>;

  /**
   * Moves everything in a directory to another path, also when a directory is there already: what is in that one
   * stays as it is, and of two files with the same path the one to move stays where it is.
   *
   * @param projectId - The project that owns both.
   * @param fromPath - The directory to empty and remove.
   * @param intoPath - Where its content goes.
   * @returns True when all of it is there; false when something stayed at the old path.
   * @throws {Error} On a storage failure; what was moved by then is at its new path.
   */
  mergeDirectory(projectId: ProjectId, fromPath: FilePath, intoPath: FilePath): Promise<boolean>;

  /**
   * Takes a node's file or directory out of the tree in one step, to where no user, listing, export or git
   * action sees it.
   *
   * @param projectId - The project that owns it.
   * @param fileNodeId - Its node.
   * @param filePath - Where it is.
   * @returns What was set aside, or null when there is nothing at the path.
   * @throws {Error} When the storage refuses it; it is then where it was.
   */
  setAside(projectId: ProjectId, fileNodeId: FileNodeId, filePath: FilePath): Promise<FilesSetAside | null>;

  /**
   * Finds everything that is set aside, in every project: what is being deleted this moment, and what a process
   * left that ended in the middle of it.
   *
   * @returns All of it.
   * @throws {Error} On a storage failure.
   */
  listSetAside(): Promise<readonly FilesSetAside[]>;

  /**
   * Creates the directory and all intermediate directories. No-op if already exists.
   *
   * @param projectId - The project that owns the directory.
   * @param directoryPath - The absolute path of the directory to create.
   * @returns A promise that resolves when the directory exists.
   */
  createDirectory(projectId: ProjectId, directoryPath: FilePath): Promise<void>;

  /**
   * Recursively removes the directory and all contents.
   *
   * @param projectId - The project that owns the directory.
   * @param directoryPath - The absolute path of the directory to remove.
   * @returns A promise that resolves when the directory has been removed.
   */
  removeDirectory(projectId: ProjectId, directoryPath: FilePath): Promise<void>;

  /**
   * Removes the directory only if there is nothing in it, in one step, so that a file put into it at the same
   * moment is never taken along. For `/` that is the project's own directory; an empty folder of saved
   * document states does not count as something in it.
   *
   * @param projectId - The project that owns the directory.
   * @param directoryPath - The absolute path of the directory within the project.
   * @returns True when there is no such directory any more; false when something is in it.
   * @throws {Error} On a path outside the project's content or a storage failure.
   */
  removeEmptyDirectory(projectId: ProjectId, directoryPath: FilePath): Promise<boolean>;

  /**
   * Removes the entire project directory tree (called on project deletion).
   *
   * @param projectId - The project whose storage tree should be deleted.
   * @returns A promise that resolves when the project tree has been removed.
   */
  removeProject(projectId: ProjectId): Promise<void>;

  /**
   * Returns a readable stream for the file, or null if the file does not exist.
   * Used for streaming downloads — no file content is buffered in memory.
   *
   * @param projectId - The project that owns the file.
   * @param filePath - The path of the file within the project.
   * @returns A Readable stream, or null if the file is not found.
   */
  readStream(projectId: ProjectId, filePath: FilePath): Promise<Readable | null>;
}
