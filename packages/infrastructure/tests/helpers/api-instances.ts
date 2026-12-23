import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import type { TestContainer } from './prisma-test-container';

/**
 * Opens clients that stand for separate API processes on one database, each with its own pool. One
 * client's pool lets only a handful of transactions run at once, so a race through it never meets the
 * contention that several processes create together.
 *
 * @param container - The running test database.
 * @param count - How many processes to stand for.
 * @param poolSize - Connections each may hold; `count × poolSize` stays under the server's limit of 100.
 * @returns The clients; close them with {@link closeApiInstances}.
 */
export function openApiInstances(container: TestContainer, count = 4, poolSize = 16): PrismaClient[] {
  const url = `postgresql://test:test@${container.container.getHost()}:${container.container.getMappedPort(5432)}/test`;
  return Array.from({ length: count }, () => new PrismaClient({ adapter: new PrismaPg({ connectionString: url, max: poolSize }) }));
}

/**
 * Disconnects what {@link openApiInstances} opened.
 *
 * @param instances - The clients.
 * @returns Once all are closed.
 */
export async function closeApiInstances(instances: readonly PrismaClient[]): Promise<void> {
  await Promise.all(instances.map((instance) => instance.$disconnect()));
}

/**
 * Hands out the given items in turn, so consecutive calls land on different processes.
 *
 * @param items - What to hand out; at least one.
 * @returns The next item on each call.
 * @throws {Error} When there is nothing to hand out.
 */
export function inTurn<T>(items: readonly T[]): () => T {
  let turn = 0;
  return () => {
    const item = items[turn % items.length];
    if (item === undefined) throw new Error('Nothing to hand out');
    turn += 1;
    return item;
  };
}
