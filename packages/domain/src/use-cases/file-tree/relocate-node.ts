import { FileNode } from '../../entities/file-node';
import { FileNodeId } from '../../value-objects/ids/file-node-id';
import { FilePath } from '../../value-objects/files/file-path';
import { Timestamps } from '../../value-objects/common/timestamps';
import { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import { ProjectFileStore } from '../../ports/storage/project-file-store';
import { Logger } from '../../ports/observability/logger';
import { FileConflictError } from '../../errors/file-tree/file-conflict';
import { Result } from '../../types/result';
import { stripLeadingSlash } from './reference-rewrite';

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
 * all of that happens or none of it. The files move while the database holds the new paths unsaved, which
 * keeps every write by path away from them, and are put back when it can not save them after all.
 * References in other files are not touched.
 *
 * @param deps - The database and the disk.
 * @param node - The node as it is now.
 * @param place - Where it goes, a path other than its own.
 * @returns The old and new project-relative path of every file that changed its path; that the place is taken; or
 *   null, with nothing done, when the node or the folder it goes into was renamed, moved or deleted meanwhile.
 * @throws {Error} On a storage failure; the node is then where it was, unless the log says that its files are not.
 */
export async function relocateNode(
  deps: RelocateNodeDeps,
  node: FileNode,
  place: NewPlace,
): Promise<Result<Map<string, string>, FileConflictError> | null> {
  const { fileNodeRepo, fileStore, logger } = deps;
  const relocated = new FileNode(node.id, node.projectId, place.parentId, place.name, node.type, place.path, new Timestamps(node.createdAt, new Date()));

  const pathChanges = new Map<string, string>();
  let areMoved = false;
  const moveFiles = async (newPaths: readonly FilePath[]): Promise<Result<void, FileConflictError>> => {
    // Only now is it certain what is in the folder.
    for (const { value } of newPaths) {
      pathChanges.set(stripLeadingSlash(node.path.value + value.slice(place.path.value.length)), stripLeadingSlash(value));
    }
    if (!fileStore) return { success: true, value: undefined };
    const moved = await fileStore.move(node.projectId, node.path, place.path);
    areMoved = moved.success;
    return moved;
  };

  try {
    const saved = await fileNodeRepo.relocate(relocated, node.path, moveFiles);
    if (!saved?.success) return saved;
  } catch (error) {
    if (!areMoved) throw error;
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

/**
 * Asks the database where it has a node, a few times when it does not answer.
 *
 * @param fileNodeRepo - The tree.
 * @param id - The node.
 * @returns Its path; null for no such node, undefined for no answer.
 */
export async function storedPath(fileNodeRepo: FileNodeRepository, id: FileNodeId): Promise<FilePath | null | undefined> {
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

/**
 * Moves a node's files back to where the database still has them. Somebody who had waited for the folder may have
 * written into its old directory by then: that stays, and the files go back beside it. A failure is logged.
 */
async function putBack({ fileStore, logger }: RelocateNodeDeps, node: FileNode, from: FilePath): Promise<void> {
  if (!fileStore) return;
  const meta = placesOf(node, from);
  try {
    let areBack: boolean;
    if (node.type.value === 'folder') {
      areBack = await fileStore.mergeDirectory(node.projectId, from, node.path);
    } else {
      const moved = await fileStore.move(node.projectId, from, node.path);
      areBack = moved.success;
    }
    if (!areBack) logger?.warn('Could not move all files back to their old path after the new one was not saved, as others are there', meta);
  } catch (error) {
    logger?.warn('Could not move files back to their old path after the new one was not saved', { ...meta, error });
  }
}
