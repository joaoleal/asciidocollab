import { Prisma } from '@prisma/client';
import { asContention } from './database-contention';

/**
 * What is locked to serialise the writes against one limit: the row of the agent grant the limit belongs to, or of
 * the project when it covers every suggestion there. The limit on programs people asked for belongs to no row, so
 * those requests take turns on a lock of the clients' table.
 */
export type LimitOwner =
  | { readonly kind: 'grant'; readonly id: string }
  | { readonly kind: 'project'; readonly id: string }
  | { readonly kind: 'client-requests' };

/** How long a transaction may wait for a connection, in ms; the creations of one owner queue up behind each other. */
const MAX_WAIT_MS = 10_000;

/** How long a transaction may run, in ms, waiting for the owner's lock included. */
const TIMEOUT_MS = 10_000;

/**
 * Builds the statement that takes the owner's lock. `FOR NO KEY UPDATE` conflicts with itself, so two
 * writers against the same limit take turns, but not with the key-share lock a foreign key check takes,
 * so inserting rows that point at the owner is never held up by it. The table lock conflicts with itself
 * and with no read or row write, so only other requests wait for it.
 *
 * @param owner - Whose limit the caller checks.
 * @returns A `SELECT … FOR NO KEY UPDATE` of that one row, or the table's lock.
 */
function lockStatement(owner: LimitOwner): Prisma.Sql {
  if (owner.kind === 'grant') return Prisma.sql`SELECT 1 FROM "agent_grants" WHERE "id" = ${owner.id}::uuid FOR NO KEY UPDATE`;
  if (owner.kind === 'client-requests') return Prisma.sql`LOCK TABLE "agent_clients" IN SHARE UPDATE EXCLUSIVE MODE`;
  return Prisma.sql`SELECT 1 FROM "Project" WHERE "id" = ${owner.id}::uuid FOR NO KEY UPDATE`;
}

/** The one thing a row-locked run needs of the database client: an interactive transaction. */
export interface RowLockClient {
  /**
   * Runs work in one transaction.
   *
   * @param work - What to do inside the transaction.
   * @param options - How the transaction runs.
   * @param options.isolationLevel - Always `ReadCommitted` here, so each statement sees what committed before it.
   * @param options.maxWait - How long to wait for a connection, in ms.
   * @param options.timeout - How long the transaction may run, in ms.
   * @returns What the work returned.
   * @throws {Error} When the work or the commit fails.
   */
  $transaction<T>(
    work: (transaction: Prisma.TransactionClient) => Promise<T>,
    options: { isolationLevel: 'ReadCommitted'; maxWait: number; timeout: number },
  ): Promise<T>;
}

/**
 * Runs a check against a limit and the write it allows as one turn on the owner's row lock. The lock
 * is taken first, at read committed, so every statement after it sees all that the previous holder
 * committed: of writers that would pass the limit together, each counts the others' rows and none is
 * refused for having raced, however many there are. A serializable transaction gets the same count
 * right only by failing the losers, and under enough of them no bounded retry is enough.
 *
 * @param prisma - Client for the instance database.
 * @param owner - The row whose lock the work runs under; a missing row locks nothing, and the work's insert then fails its foreign key.
 * @param work - The count and the write; it runs once.
 * @returns What the work returned.
 * @throws {DatabaseContentionError} When the transaction could not start or finish in time, or met a deadlock.
 * @throws {Error} What the work throws, or on another storage failure.
 */
export async function underRowLock<T>(
  prisma: RowLockClient,
  owner: LimitOwner,
  work: (transaction: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  try {
    return await prisma.$transaction(
      async (transaction) => {
        await transaction.$executeRaw(lockStatement(owner));
        return work(transaction);
      },
      { isolationLevel: 'ReadCommitted', maxWait: MAX_WAIT_MS, timeout: TIMEOUT_MS },
    );
  } catch (error) {
    throw asContention(error);
  }
}
