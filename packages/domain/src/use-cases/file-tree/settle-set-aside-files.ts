import { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import { ProjectRepository } from '../../ports/project/project.repository';
import { FilesSetAside, ProjectFileStore } from '../../ports/storage/project-file-store';
import { Logger } from '../../ports/observability/logger';

/** How long to wait for a deletion under way, in ms: one that is takes care of its files itself. */
const DELETION_WAIT_MS = 1000;

/** How many are settled at the same time. */
const SETTLED_AT_ONCE = 8;

/** What became of the files that were set aside. */
export interface SettledFiles {
  /** How many went back to their node. */
  readonly putBack: number;
  /** How many were removed, their node being deleted. */
  readonly removed: number;
}

/**
 * Gives files that were set aside back to their node, or removes them when it is deleted. The node is held
 * meanwhile, so while its deletion is under way, by whatever process, this waits.
 *
 * @param fileNodeRepo - Knows whether the node is there, and where.
 * @param files - What was set aside.
 * @param waitMs - How long to wait for a deletion under way.
 * @returns True when they went back, false when they were removed.
 * @throws {Error} On a storage failure, or when the deletion took longer; the files are then still set aside.
 */
export async function settleSetAside(
  fileNodeRepo: Pick<FileNodeRepository, 'whileInPlace'>,
  files: FilesSetAside,
  waitMs?: number,
): Promise<boolean> {
  const back = await fileNodeRepo.whileInPlace(files.fileNodeId, (path) => files.putBack(path), waitMs);
  if (back === null) await files.discard();
  return back !== null;
}

/**
 * Settles what processes left that ended in the middle of a deletion: files set aside of a node that is still
 * there, or that is gone while they are not.
 */
export class SettleSetAsideFilesUseCase {
  /** @param dependencies - The stores that know the projects, their nodes and their files, and a log for failures. */
  constructor(
    private readonly dependencies: {
      /** Knows the nodes. */
      readonly fileNodeRepo: Pick<FileNodeRepository, 'whileInPlace'>;
      /** Knows the projects. */
      readonly projectRepo: Pick<ProjectRepository, 'findById'>;
      /** Holds the files. */
      readonly fileStore: Pick<ProjectFileStore, 'listSetAside'>;
      /** Told of each that could not be settled. */
      readonly logger?: Logger;
    },
  ) {}

  /**
   * Settles all there is. Files of a project the database does not know are left alone: a deleted project takes
   * its files along, so the database may be the wrong one.
   *
   * @returns How many were put back and how many removed.
   * @throws {Error} When the files can not be listed.
   */
  async execute(): Promise<SettledFiles> {
    const { fileNodeRepo, projectRepo, fileStore, logger } = this.dependencies;
    const settled = { putBack: 0, removed: 0 };
    const all = await fileStore.listSetAside();
    const settle = async (files: FilesSetAside): Promise<void> => {
      try {
        if ((await projectRepo.findById(files.projectId)) === null) return;
        const isBack = await settleSetAside(fileNodeRepo, files, DELETION_WAIT_MS);
        settled[isBack ? 'putBack' : 'removed'] += 1;
      } catch (error) {
        logger?.warn('Could not settle the files of an unfinished deletion; trying again later', {
          projectId: files.projectId.value,
          fileNodeId: files.fileNodeId.value,
          error,
        });
      }
    };
    for (let start = 0; start < all.length; start += SETTLED_AT_ONCE) {
      await Promise.all(all.slice(start, start + SETTLED_AT_ONCE).map(settle));
    }
    return settled;
  }
}
