import { Prisma } from '@prisma/client';

/**
 * Whether a write failed because the row it refers to does not exist. For a row owned by a project or
 * a repository link that means the owner was deleted while the write was on its way — a normal race
 * the adapters report as a typed domain error instead of letting the Prisma error escape.
 *
 * @param error - Whatever the Prisma call rejected with.
 * @returns True for Prisma's foreign-key violation (`P2003`), false for anything else.
 */
export function isForeignKeyViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003';
}
