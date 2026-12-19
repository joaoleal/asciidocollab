import { DatabasePasswordMissingError } from '@asciidocollab/infrastructure';
import { startScramOnlyPostgres, type ScramOnlyPostgres } from '@asciidocollab/testing';
import { openDatabase } from '../../src/bootstrap/database';

describe('openDatabase', () => {
  let postgres: ScramOnlyPostgres;

  beforeEach(async () => {
    postgres = await startScramOnlyPostgres();
  });

  afterEach(async () => {
    await postgres.close();
  });

  it('refuses to start when the database asks for a password the URL does not give', async () => {
    const previous = process.env.PGPASSWORD;
    delete process.env.PGPASSWORD;
    try {
      await expect(openDatabase(postgres.url)).rejects.toBeInstanceOf(DatabasePasswordMissingError);
    } finally {
      if (previous !== undefined) process.env.PGPASSWORD = previous;
    }
  });

  it('opens the client when the database cannot be reached, leaving that to the usual handling', async () => {
    const prisma = await openDatabase('postgresql://api-test:unused@127.0.0.1:1/nothing');
    await prisma.$disconnect();
  });
});
