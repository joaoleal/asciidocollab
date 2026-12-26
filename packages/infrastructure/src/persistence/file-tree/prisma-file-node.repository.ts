import { Prisma, PrismaClient } from '@prisma/client';
import { FileConflictError, FileNode, FileNodeId, ProjectId, FileNodeType, FilePath, Timestamps, FileNodeRepository } from '@asciidocollab/domain';
import type { Result } from '@asciidocollab/domain';
import { NOT_YET, takeTurn, WORK_TIMEOUT_MS, workInPlace } from './file-in-place';

/** How long a change of place may take, in ms: far longer than the largest folder does. */
const RELOCATE_TIMEOUT_MS = 600_000;

/** Ends a transaction whose files can not go to their new place, so that nothing of it is saved. */
class PlaceTaken extends Error {
  /** @param conflict - What is in the way. */
  constructor(readonly conflict: FileConflictError) {
    super(conflict.message);
  }
}

/**
 * Prisma-backed implementation of the `FileNodeRepository` interface.
 * Maps between domain `FileNode` entities and the `FileNode` database table.
 * File nodes form a tree structure via `parentId` within a project.
 */
export class PrismaFileNodeRepository implements FileNodeRepository {
  /** Creates a new PrismaFileNodeRepository. */
  constructor(
    /** The Prisma client used for database operations. */
    private readonly prisma: PrismaClient,
  ) {}

  /**
   * @param id - The unique identifier of the file node.
   * @returns The file node if found, null otherwise.
   */
  async findById(id: FileNodeId): Promise<FileNode | null> {
    const record = await this.prisma.fileNode.findUnique({ where: { id: id.value } });
    return record ? toDomainFileNode(record) : null;
  }

  /**
   * @param parentId - The parent folder's identifier.
   * @returns All direct children of the given parent node.
   */
  async findByParentId(parentId: FileNodeId): Promise<FileNode[]> {
    const records = await this.prisma.fileNode.findMany({ where: { parentId: parentId.value } });
    return records.map(toDomainFileNode);
  }

  /**
   * @param projectId - The project ID to filter by.
   * @returns All file nodes belonging to the given project.
   */
  async findByProjectId(projectId: ProjectId): Promise<FileNode[]> {
    const records = await this.prisma.fileNode.findMany({ where: { projectId: projectId.value } });
    return records.map(toDomainFileNode);
  }

  /**
   * Creates or updates a file node. Uses upsert so the same method
   * handles both insert and update.
   * 
   * @param fileNode - The file node entity to persist.
   */
  async save(fileNode: FileNode): Promise<void> {
    const data = toPersistenceFileNode(fileNode);
    await this.prisma.fileNode.upsert({ where: { id: fileNode.id.value }, create: data, update: data });
  }

  /**
   * Holds the folder's key, as the new row's reference to it does anyway, while the node is made and inserted.
   * A change of the folder's path waits for that, since the path is part of a unique index; other changes of
   * place in the project do not.
   *
   * @param fileNode - The new node.
   * @param folderPath - Where the caller saw its folder.
   * @param makeOnDisk - Makes it on disk.
   * @returns Nothing once it is there, that its place is taken, or null when the folder is gone or elsewhere.
   * @throws {Error} Whatever `makeOnDisk` throws, or a database failure; the node is then not added.
   */
  async add(
    fileNode: FileNode,
    folderPath: FilePath,
    makeOnDisk: () => Promise<Result<void, FileConflictError>>,
  ): Promise<Result<void, FileConflictError> | null> {
    const id = fileNode.parentId?.value ?? null;
    if (id === null) return null;
    const projectId = fileNode.projectId.value;
    return takeTurn(this.prisma, WORK_TIMEOUT_MS, async (transaction) => {
      // The new row refers to its project too. A deletion of that takes the project first and its folders after.
      const [project] = await transaction.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Project" WHERE "id" = ${projectId}::uuid FOR KEY SHARE SKIP LOCKED`;
      if (!project) return (await transaction.project.count({ where: { id: projectId } })) === 0 ? null : NOT_YET;
      const [folder] = await transaction.$queryRaw<{ path: string }[]>`
        SELECT "path" FROM "FileNode" WHERE "id" = ${id}::uuid FOR KEY SHARE SKIP LOCKED
      `;
      if (!folder) return (await transaction.fileNode.count({ where: { id } })) === 0 ? null : NOT_YET;
      if (folder.path !== folderPath.value) return null;
      const made = await makeOnDisk();
      if (made.success) await transaction.fileNode.create({ data: toPersistenceFileNode(fileNode) });
      return made;
    });
  }

  /**
   * Holds the node's row, shared, in a transaction around the work, which keeps every rename, move and
   * deletion of it waiting, from this process or another. The work must not query the database.
   *
   * @param id - Whose row is held.
   * @param work - What to do with its path.
   * @param waitMs - How long to wait for a change of its place under way.
   * @returns What the work returned; null, without running it, when there is no such node.
   * @throws {Error} Whatever the work throws, or a database failure before or after it.
   */
  async whileInPlace<T>(id: FileNodeId, work: (path: FilePath) => Promise<T>, waitMs?: number): Promise<{ readonly value: T } | null> {
    return workInPlace(this.prisma, id.value, work, WORK_TIMEOUT_MS, waitMs);
  }

  /**
   * Saves a node under its new path, with the paths of everything below it, and has the files moved, in one
   * transaction. Its updates hold the rows of all these nodes, so no write into one of their files runs until
   * it is over; the files move right before the commit, so the two disagree for an instant only. Changes of
   * place in one project take turns, as two that touch the same nodes could wait for each other. They do so on
   * the row of the root folder, which nothing else holds: a deletion would need the project's after a node's.
   *
   * @param fileNode - The node with its new path, name and parent.
   * @param previousPath - The path it is stored under now.
   * @param moveFiles - Moves the files on disk; run once every path is updated, with those of the files.
   * @returns Nothing once saved, that the place is taken, or null when the node or its new folder is elsewhere by
   *   now; nothing is saved in the last two.
   * @throws {Error} On a storage failure; nothing is then saved.
   */
  async relocate(
    fileNode: FileNode,
    previousPath: FilePath,
    moveFiles: (newPaths: readonly FilePath[]) => Promise<Result<void, FileConflictError>>,
  ): Promise<Result<void, FileConflictError> | null> {
    const id = fileNode.id.value;
    const projectId = fileNode.projectId.value;
    const parentId = fileNode.parentId?.value ?? null;
    const prefix = `${previousPath.value}/`;
    if (fileNode.path.value.startsWith(prefix)) throw new Error(`${previousPath.value} can not go into itself`);
    try {
      return await takeTurn(this.prisma, RELOCATE_TIMEOUT_MS, async (transaction) => {
        const [turn] = await transaction.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "FileNode" WHERE "projectId" = ${projectId}::uuid AND "parentId" IS NULL FOR NO KEY UPDATE SKIP LOCKED
        `;
        if (!turn && (await transaction.fileNode.count({ where: { projectId, parentId: null } })) > 0) return NOT_YET;
        const before = await transaction.fileNode.findFirst({ where: { id, path: previousPath.value }, select: { parentId: true } });
        if (before === null) return null;
        if (parentId !== null && parentId !== before.parentId) {
          const parent = await transaction.fileNode.findUnique({ where: { id: parentId }, select: { path: true } });
          if (parent === null || !fileNode.path.value.startsWith(parent.path === '/' ? '/' : `${parent.path}/`)) return null;
        }
        await transaction.fileNode.update({ where: { id }, data: toPersistenceFileNode(fileNode) });
        const below: { path: string; type: string }[] = [];
        // A statement does not see what was added to a folder below while it waited for that folder, so it is
        // repeated. Nothing can be added at an old path to a folder that has its new one. What is below the new
        // path is done, which ends this also when that is the old one: the disk then refuses the move.
        for (let changed = 1; changed > 0; ) {
          const nodes = await transaction.$queryRaw<{ path: string; type: string }[]>`
            UPDATE "FileNode"
            SET
              "path" = ${fileNode.path.value}::text || substr("path", char_length(${previousPath.value}::text) + 1),
              "updatedAt" = (SELECT folder."updatedAt" FROM "FileNode" AS folder WHERE folder."id" = ${id}::uuid)
            WHERE "projectId" = ${projectId}::uuid AND starts_with("path", ${prefix}::text)
              AND NOT starts_with("path", ${`${fileNode.path.value}/`}::text)
            RETURNING "path", "type"::text AS "type"
          `;
          below.push(...nodes);
          changed = nodes.length;
        }
        const files = below.filter(({ type }) => type === 'FILE').map(({ path }) => FilePath.create(path));
        const moved = await moveFiles(fileNode.type.value === 'file' ? [fileNode.path] : files);
        if (!moved.success) throw new PlaceTaken(moved.error);
        return moved;
      });
    } catch (error) {
      if (error instanceof PlaceTaken) return { success: false, error: error.conflict };
      // Of the two updates only that of the node itself has this code: a path below it is taken only by a
      // record that fits no tree, which is a failure and no conflict to tell the user of.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return { success: false, error: new FileConflictError(`File already exists at ${fileNode.path.value}`) };
      }
      // The node or its new folder was deleted while this waited for that. The files are not moved yet.
      if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2025', 'P2003'].includes(error.code)) return null;
      throw error;
    }
  }

  /**
   * Moves a file node to a new parent folder.
   * 
   * @param id - The file node to move.
   * @param newParentId - The target parent folder.
   */
  async move(id: FileNodeId, newParentId: FileNodeId): Promise<void> {
    await this.prisma.fileNode.update({
      where: { id: id.value },
      data: { parentId: newParentId.value },
    });
  }

  /**
   * Deletes a node once no write into its file and no change of its place is under way.
   *
   * @param id - The unique identifier of the file node to delete.
   * @throws {DatabaseContentionError} When what was under way did not end in time.
   */
  async delete(id: FileNodeId): Promise<void> {
    await takeTurn(this.prisma, WORK_TIMEOUT_MS, async (transaction) => {
      const [held] = await transaction.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "FileNode" WHERE "id" = ${id.value}::uuid FOR UPDATE SKIP LOCKED
      `;
      if (held) await transaction.fileNode.delete({ where: { id: id.value } });
      else if ((await transaction.fileNode.count({ where: { id: id.value } })) > 0) return NOT_YET;
      return null;
    });
  }

  /**
   * Deletes a node with all below it once no write into its files, rename or addition to it is under way. With
   * all the rows held nothing more can be added or moved, so what is in it is known; a node left behind would
   * lose its folder. Its file or directory is taken away right before the commit, so whoever may use its name
   * next finds none.
   * The ids go as one array: as a parameter each, a large folder would have too many for one statement.
   *
   * @param id - The file or folder.
   * @param ids - Everything below it and the node itself, deleted in one transaction.
   * @param takeAway - Takes its file or directory away.
   * @returns True once deleted; false, with nothing done, when it holds a node that is not named, one is not in it
   *   any more, or it is gone.
   * @throws {DatabaseContentionError} When what was under way did not end in time.
   */
  async deleteWithFiles(id: FileNodeId, ids: readonly FileNodeId[], takeAway: (path: FilePath) => Promise<void>): Promise<boolean> {
    const named = ids.map(({ value }) => value);
    return takeTurn(this.prisma, RELOCATE_TIMEOUT_MS, async (transaction) => {
      const held = await transaction.$queryRaw<{ id: string; path: string; parentId: string | null }[]>`
        SELECT "id", "path", "parentId" FROM "FileNode" WHERE "id" = ANY(${named}::uuid[]) FOR UPDATE SKIP LOCKED
      `;
      const [{ there }] = await transaction.$queryRaw<[{ there: number }]>`
        SELECT count(*)::int AS "there" FROM "FileNode" WHERE "id" = ANY(${named}::uuid[])
      `;
      if (held.length < there) return NOT_YET;
      const node = held.find((row) => row.id === id.value);
      // By their folders and not by their paths, as the caller lists them: a path in an old database may be wrong.
      const folders = new Set(held.map((row) => row.id));
      if (!node || held.some((row) => row !== node && !(row.parentId !== null && folders.has(row.parentId)))) return false;
      const [{ children }] = await transaction.$queryRaw<[{ children: number }]>`
        SELECT count(*)::int AS "children" FROM "FileNode" WHERE "parentId" = ANY(${named}::uuid[])
      `;
      if (children >= held.length) return false;
      await transaction.$executeRaw`DELETE FROM "FileNode" WHERE "id" = ANY(${named}::uuid[])`;
      await takeAway(FilePath.create(node.path));
      return true;
    });
  }
}

type FileNodeRecord = {
  id: string; projectId: string; parentId: string | null;
  name: string; type: string; path: string; createdAt: Date; updatedAt: Date;
};

function toDomainFileNode(record: FileNodeRecord): FileNode {
  return new FileNode(
    FileNodeId.create(record.id),
    ProjectId.create(record.projectId),
    record.parentId ? FileNodeId.create(record.parentId) : null,
    record.name,
    FileNodeType.create(record.type.toLowerCase()),
    FilePath.create(record.path),
    new Timestamps(record.createdAt, record.updatedAt),
  );
}

function toPersistenceFileNode(fileNode: FileNode): Prisma.FileNodeUncheckedCreateInput {
  return {
    id: fileNode.id.value,
    projectId: fileNode.projectId.value,
    parentId: fileNode.parentId?.value ?? null,
    name: fileNode.name,
    type: fileNode.type.value === 'file' ? 'FILE' : 'FOLDER',
    path: fileNode.path.value,
    createdAt: fileNode.createdAt,
    updatedAt: fileNode.updatedAt,
  };
}
