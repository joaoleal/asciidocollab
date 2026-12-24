import { Prisma } from '@prisma/client';
import { serializable, type SerializableClient } from '../../src/persistence/serializable-transaction';
import { DatabaseContentionError } from '../../src/persistence/database-contention';

/** The refusal the database gives a serializable transaction that lost against a concurrent one. */
function conflict(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError('could not serialize access', { code: 'P2034', clientVersion: 'test' });
}

/** A client whose transactions lose `losses` times, then return `done`; it notes when each began. */
function losingClient(losses: number): { client: SerializableClient; starts: number[] } {
  const starts: number[] = [];
  const client: SerializableClient = {
    async $transaction<T>(): Promise<T> {
      starts.push(performance.now());
      if (starts.length <= losses) throw conflict();
      throw new Error('done');
    },
  };
  return { client, starts };
}

/** The pauses between one attempt and the next, in ms. */
function pauses(starts: readonly number[]): number[] {
  return starts.slice(1).map((start, index) => start - (starts[index] ?? start));
}

describe('a serializable transaction that loses against concurrent ones', () => {
  it('is tried again after a pause that grows, so the losers do not meet again at once', async () => {
    const { client, starts } = losingClient(5);

    await expect(serializable(client, async () => 'never')).rejects.toThrow('done');

    expect(starts).toHaveLength(6);
    const waited = pauses(starts);
    expect(Math.min(...waited)).toBeGreaterThanOrEqual(1);
    expect(waited.at(-1)).toBeGreaterThan(waited[0] ?? Infinity);
  });

  it('pauses for different times in different callers, so they spread out', async () => {
    const runs = await Promise.all(
      Array.from({ length: 8 }, async () => {
        const { client, starts } = losingClient(3);
        await expect(serializable(client, async () => 'never')).rejects.toThrow('done');
        return pauses(starts).at(-1) ?? 0;
      }),
    );
    expect(new Set(runs.map((pause) => Math.round(pause))).size).toBeGreaterThan(1);
  });

  it('gives up after a bounded number of attempts, within a bounded time, with an error that says to retry', async () => {
    const { client, starts } = losingClient(Number.POSITIVE_INFINITY);
    const began = performance.now();

    const failure = await serializable(client, async () => 'never').catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(DatabaseContentionError);
    expect(failure).toHaveProperty('cause', expect.any(Prisma.PrismaClientKnownRequestError));

    expect(starts).toHaveLength(10);
    expect(performance.now() - began).toBeLessThan(2000);
  });

  it('is not tried again when it fails for another reason', async () => {
    const { client, starts } = losingClient(0);

    await expect(serializable(client, async () => 'never')).rejects.toThrow('done');

    expect(starts).toHaveLength(1);
  });
});
