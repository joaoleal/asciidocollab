import { Prisma } from '@prisma/client';
import { DatabaseContentionError } from '../../src/persistence/database-contention';
import { underRowLock, type LimitOwner, type RowLockClient } from '../../src/persistence/row-locked-transaction';

/** A refusal with Prisma's own code. */
function refusal(code: string): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError('refused', { code, clientVersion: 'test' });
}

/** A client whose every transaction fails with `error`; it notes the options each was started with. */
function failingClient(error: unknown): { client: RowLockClient; options: unknown[] } {
  const options: unknown[] = [];
  const client: RowLockClient = {
    async $transaction<T>(_work: unknown, given: unknown): Promise<T> {
      options.push(given);
      throw error;
    },
  };
  return { client, options };
}

const GRANT: LimitOwner = { kind: 'grant', id: '550e8400-e29b-41d4-a716-446655440001' };

describe('a write against a limit, run under its owner’s row lock', () => {
  it('runs once at read committed, so each statement after the lock sees what the previous holder committed', async () => {
    const { client, options } = failingClient(new Error('done'));

    await expect(underRowLock(client, GRANT, async () => 'never')).rejects.toThrow('done');

    expect(options).toEqual([expect.objectContaining({ isolationLevel: 'ReadCommitted' })]);
  });

  it.each([
    ['a deadlock or write conflict', 'P2034'],
    ['a transaction that could not start or finish in time', 'P2028'],
  ])('turns %s into an error that says to retry, keeping the cause', async (_case, code) => {
    const cause = refusal(code);
    const { client } = failingClient(cause);

    const failure = await underRowLock(client, GRANT, async () => 'never').catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(DatabaseContentionError);
    expect(failure).toHaveProperty('cause', cause);
  });

  it('lets any other failure through as it is', async () => {
    const cause = refusal('P2003');
    const { client } = failingClient(cause);

    await expect(underRowLock(client, { kind: 'project', id: GRANT.id }, async () => 'never')).rejects.toBe(cause);
  });
});
