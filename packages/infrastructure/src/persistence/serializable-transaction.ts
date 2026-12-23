import type { Prisma } from '@prisma/client';
import { asContention, lostToAnother } from './database-contention';

/** How often a transaction that lost against a concurrent one is tried again before it is an error. */
const MAX_ATTEMPTS = 10;

/** The pause before the second attempt, in ms; it doubles with each further attempt. */
const FIRST_PAUSE_MS = 5;

/** The longest pause between two attempts, in ms; ten attempts then wait at most about 0.6 s in all. */
const MAX_PAUSE_MS = 100;

/**
 * Waits before an attempt that follows a lost one. Retried at once, the transactions that lost to the
 * same winner meet again and most lose again; half of each pause is random, so they spread out.
 *
 * @param attempt - The attempt that was just lost, from 1.
 * @returns Once the pause is over.
 */
function pauseAfter(attempt: number): Promise<void> {
  const pause = Math.min(MAX_PAUSE_MS, FIRST_PAUSE_MS * 2 ** (attempt - 1));
  return new Promise((resolve) => setTimeout(resolve, pause / 2 + Math.random() * (pause / 2)));
}

/** The one thing a serializable run needs of the database client: an interactive transaction. */
export interface SerializableClient {
  /**
   * Runs work in one transaction at the given isolation level.
   *
   * @param work - What to do inside the transaction.
   * @param options - How the transaction runs.
   * @param options.isolationLevel - Always `Serializable` here, so concurrent transactions never see each other's writes.
   * @returns What the work returned.
   * @throws {Error} When the work or the commit fails.
   */
  $transaction<T>(work: (transaction: Prisma.TransactionClient) => Promise<T>, options: { isolationLevel: 'Serializable' }): Promise<T>;
}

/**
 * Runs work as if no other transaction ran at the same time, again after a short random pause when the
 * database found one that did. Under heavy contention every attempt can lose; a write checked against
 * a limit runs under `underRowLock` instead, which never makes a writer lose.
 *
 * @param prisma - Client for the instance database.
 * @param work - What to do inside the transaction; it may run more than once.
 * @returns What the work returned.
 * @throws {DatabaseContentionError} When it keeps losing against concurrent transactions, or cannot start in time.
 * @throws {Error} When the work fails for another reason.
 */
export async function serializable<T>(prisma: SerializableClient, work: (transaction: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await prisma.$transaction(work, { isolationLevel: 'Serializable' });
    } catch (error) {
      if (!lostToAnother(error) || attempt === MAX_ATTEMPTS) throw asContention(error);
      await pauseAfter(attempt);
    }
  }
}
