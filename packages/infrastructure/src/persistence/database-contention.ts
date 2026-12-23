import { Prisma } from '@prisma/client';

/**
 * Thrown when the database turned a transaction away because others held what it needed: a
 * serialization failure or deadlock that outlived its retries, or a transaction that could not start
 * or finish in time. Nothing was written, so the request may be sent again; callers answer 503.
 */
export class DatabaseContentionError extends Error {
  /** @param options - Carries the database's own error as `cause`. */
  constructor(options?: { cause?: unknown }) {
    super('The database is busy with concurrent transactions; retry the request', options);
    this.name = 'DatabaseContentionError';
  }
}

/** Prisma's codes for a transaction lost to a concurrent one (write conflict or deadlock), and for one that timed out. */
const CONTENTION_CODES: ReadonlySet<string> = new Set(['P2034', 'P2028']);

/**
 * Tells whether the database refused a transaction because of a concurrent one. Prisma reports it with
 * its own code during a query, and as the driver's bare error when the refusal comes at the commit.
 *
 * @param error - What the transaction failed with.
 * @returns True when running it again can succeed.
 */
export function lostToAnother(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) return error.code === 'P2034';
  if (!(error instanceof Error) || typeof error.cause !== 'object' || error.cause === null) return false;
  return 'kind' in error.cause && error.cause.kind === 'TransactionWriteConflict';
}

/**
 * Turns a refusal caused by concurrent transactions into a {@link DatabaseContentionError}, so it
 * reaches the client as "retry" and not as an internal error; any other error is returned as it is.
 *
 * @param error - What the transaction failed with.
 * @returns The error to throw.
 */
export function asContention(error: unknown): unknown {
  const timedOut = error instanceof Prisma.PrismaClientKnownRequestError && CONTENTION_CODES.has(error.code);
  return timedOut || lostToAnother(error) ? new DatabaseContentionError({ cause: error }) : error;
}
