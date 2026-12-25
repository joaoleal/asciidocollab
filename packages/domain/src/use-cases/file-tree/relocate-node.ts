import { FileNode } from '../../entities/file-node';
import { FileNodeId } from '../../value-objects/ids/file-node-id';
import { FilePath } from '../../value-objects/files/file-path';
import { Timestamps } from '../../value-objects/common/timestamps';
import { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import { ProjectFileStore } from '../../ports/storage/project-file-store';
import { Logger } from '../../ports/observability/logger';
import { FileConflictError } from '../../errors/file-tree/file-conflict';
import { Result } from '../../types/result';
import { capturePathChanges } from './reference-rewrite';

/** How often the database is asked where a node is after it failed to save its new place: a short restart's worth. */
const QUESTIONS = 5;

/** How long each question has, and how long to wait before the next: two and a half seconds in all. */
const MS_PER_QUESTION = 500;

/** The tree and the disk a node changes its place in. */
export interface RelocateNodeDeps {
  /** The file tree in the database. */
  readonly fileNodeRepo: FileNodeRepository;
  /** The project's files; without it only the database changes. */
  readonly fileStore?: ProjectFileStore;
  /** Told when a failed change could not be taken back on disk. */
  readonly logger?: Logger;
}

/** Where a node goes. */
export interface NewPlace {
  /** The folder it is in afterwards; null only for the root. */
  readonly parentId: FileNodeId | null;
  /** Its name there. */
  readonly name: string;
  /** Its path there. */
  readonly path: FilePath;
}

/**
 * Gives a node another name, another folder or both, on disk and in the database, with everything in it:
 * all of that happens or none of it. The disk comes first, as only it can tell that the place is free, and
 * is put back when the database can not follow. References in other files are not touched.
 *
 * @param deps - The database and the disk.
 * @param node - The node as it is now.
 * @param place - Where it goes, a path other than its own.
 * @returns The old and new project-relative path of every file that changed its path, or that the place is taken.
 * @throws {Error} On a storage failure; the node is then where it was, unless the log says that its files are not.
 */
export async function relocateNode(
  deps: RelocateNodeDeps,
  node: FileNode,
  place: NewPlace,
): Promise<Result<Map<string, string>, FileConflictError>> {
  const { fileNodeRepo, fileStore, logger } = deps;
  const relocated = new FileNode(node.id, node.projectId, place.parentId, place.name, node.type, place.path, new Timestamps(node.createdAt, new Date()));

  const pathChanges = await capturePathChanges(fileNodeRepo, node, place.path);
  if (fileStore) {
    const moved = await fileStore.move(node.projectId, node.path, place.path);
    if (!moved.success) return moved;
  }

  try {
    await fileNodeRepo.relocate(relocated, node.path);
  } catch (error) {
    // The answer of a write that was saved can get lost; putting the files back would then part the two.
    const stored = await storedPath(fileNodeRepo, node.id);
    if (stored?.equals(place.path)) return { success: true, value: pathChanges };
    if (stored === undefined) {
      logger?.warn('The database did not say whether it saved a new path. The files go back to the old one; if it did save, they are not where it says', placesOf(node, place.path));
    }
    await putBack(deps, node, place.path);
    throw error;
  }
  return { success: true, value: pathChanges };
}

/** Asks the database where it has a node, a few times when it does not answer; null for no such node, undefined for no answer. */
async function storedPath(fileNodeRepo: FileNodeRepository, id: FileNodeId): Promise<FilePath | null | undefined> {
  for (let question = 1; question <= QUESTIONS; question += 1) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeIsUp = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), MS_PER_QUESTION);
    });
    try {
      const stored = await Promise.race([fileNodeRepo.findById(id), timeIsUp]);
      if (stored !== undefined) {
        clearTimeout(timer);
        return stored?.path ?? null;
      }
    } catch {
      await timeIsUp;
    }
  }
  return undefined;
}

/** What an administrator needs to find a node's files. */
function placesOf(node: FileNode, to: FilePath) {
  return { projectId: node.projectId.value, fileNodeId: node.id.value, from: node.path.value, to: to.value };
}

/** Moves a node's files back to where the database still has them. */
async function putBack({ fileStore, logger }: RelocateNodeDeps, node: FileNode, from: FilePath): Promise<void> {
  if (!fileStore) return;
  const meta = placesOf(node, from);
  try {
    const back = await fileStore.move(node.projectId, from, node.path);
    if (!back.success) logger?.warn('Could not move files back to their old path after the new one was not saved', { ...meta, error: back.error });
  } catch (error) {
    logger?.warn('Could not move files back to their old path after the new one was not saved', { ...meta, error });
  }
}
