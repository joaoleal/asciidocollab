import { Prisma } from '@prisma/client';
import type { PrismaClient } from '@prisma/client';

/** How often a transaction that lost against a concurrent one is tried again before it is an error. */
const MAX_ATTEMPTS = 10;

/**
 * Tells whether the database refused a transaction because of a concurrent one. Prisma reports it with
 * its own code during a query, and as the driver's bare error when the refusal comes at the commit.
 *
 * @param error - What the transaction failed with.
 * @returns True when running it again can succeed.
 */
function lostToAnother(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) return error.code === 'P2034';
  if (!(error instanceof Error) || typeof error.cause !== 'object' || error.cause === null) return false;
  return 'kind' in error.cause && error.cause.kind === 'TransactionWriteConflict';
}

/**
 * Runs work as if no other transaction ran at the same time, again when the database found one that did.
 *
 * @param prisma - Client for the instance database.
 * @param work - What to do inside the transaction; it may run more than once.
 * @returns What the work returned.
 * @throws {Error} When the work fails, or keeps losing against concurrent transactions.
 */
export async function serializable<T>(prisma: PrismaClient, work: (transaction: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await prisma.$transaction(work, { isolationLevel: 'Serializable' });
    } catch (error) {
      if (!lostToAnother(error) || attempt === MAX_ATTEMPTS) throw error;
    }
  }
}
