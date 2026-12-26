import type { Prisma, PrismaClient } from '@prisma/client';
import { FilePath } from '@asciidocollab/domain';
import { asContention, DatabaseContentionError } from '../database-contention';

// A file is written at a path the database has, and a rename changes both. Every writer therefore holds the
// file node's row while it writes, shared with other writers, and a rename holds the rows of all the nodes it
// moves until their files are moved too. The database lets go of a row when the process that held it dies.
// Only the disk is touched under a held row: a query on another connection could wait for this very row.
//
// A rename of a large folder takes seconds. Whoever has to wait for one gives its connection back and asks
// again: the writes into that folder would otherwise take every connection there is, and leave none for
// anything else.

/** How long work may keep a file in its place, in ms: longer than any write of a file takes. */
export const WORK_TIMEOUT_MS = 60_000;

/** How long a transaction may wait for a free connection, in ms. */
const CONNECTION_WAIT_MS = 10_000;

/**
 * How long to go on asking, in ms, before the work is refused, unless its caller says. Well below the 30 seconds
 * an agent waits for an answer, so that nothing is done after its request counts as failed.
 */
const TURN_WAIT_MS = 10_000;

/** How often to ask, in ms. */
const ASK_EVERY_MS = 25;

/** What a transaction answers that found its rows held by another. */
export const NOT_YET = Symbol('held by another transaction');

/**
 * Runs a transaction that needs rows another may hold, again and again until it has them.
 *
 * @param prisma - The client whose transaction it is.
 * @param timeoutMs - How long the transaction may take once it has them.
 * @param attempt - Takes the rows with `SKIP LOCKED` and does the work, or answers {@link NOT_YET} without having done anything.
 * @param waitMs - How long to go on asking.
 * @returns What the attempt that had them returned.
 * @throws {DatabaseContentionError} When it did not get them or a connection in time, or the database ended the
 *   transaction for another's sake; nothing of it is saved.
 * @throws {Error} Whatever the attempt throws, or a database failure.
 */
export async function takeTurn<T>(
  prisma: PrismaClient,
  timeoutMs: number,
  attempt: (transaction: Prisma.TransactionClient) => Promise<T | typeof NOT_YET>,
  waitMs = TURN_WAIT_MS,
): Promise<T> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const maxWait = Math.min(CONNECTION_WAIT_MS, Math.max(ASK_EVERY_MS, deadline - Date.now()));
    const done = await prisma
      .$transaction(attempt, { isolationLevel: 'ReadCommitted', maxWait, timeout: timeoutMs })
      .catch((error: unknown) => {
        throw asContention(error);
      });
    if (done !== NOT_YET) return done;
    if (Date.now() >= deadline) throw new DatabaseContentionError();
    await new Promise((resolve) => setTimeout(resolve, ASK_EVERY_MS));
  }
}

/**
 * Runs work while a node can not change its path or be deleted.
 *
 * @param prisma - The client whose transaction keeps the node.
 * @param fileNodeId - Whose path is kept.
 * @param work - What to do with its path, on the disk or in the transaction it is given; it runs at most once.
 * @param timeoutMs - How long the work may take.
 * @param waitMs - How long to wait for a change of the node under way.
 * @returns What the work returned; null, without running it, when there is no such node.
 * @throws {DatabaseContentionError} When a change of the node under way did not end in time, or the database was too
 *   busy, before the work or after it.
 * @throws {Error} Whatever the work throws, or another database failure before or after it.
 */
export async function workInPlace<T>(
  prisma: PrismaClient,
  fileNodeId: string,
  work: (path: FilePath, transaction: Prisma.TransactionClient) => Promise<T>,
  timeoutMs = WORK_TIMEOUT_MS,
  waitMs?: number,
): Promise<{ readonly value: T } | null> {
  const attempt = async (transaction: Prisma.TransactionClient) => {
    const [node] = await transaction.$queryRaw<{ path: string }[]>`
      SELECT "path" FROM "FileNode" WHERE "id" = ${fileNodeId}::uuid FOR SHARE SKIP LOCKED
    `;
    if (node) return { value: await work(FilePath.create(node.path), transaction) };
    return (await transaction.fileNode.count({ where: { id: fileNodeId } })) === 0 ? null : NOT_YET;
  };
  return takeTurn(prisma, timeoutMs, attempt, waitMs);
}
