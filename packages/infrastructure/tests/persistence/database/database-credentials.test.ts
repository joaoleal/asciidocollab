import { Socket } from 'node:net';
import { PrismaClient } from '@asciidocollab/db';
import { PrismaPg } from '@prisma/adapter-pg';
import { startTestContainer, stopTestContainer, type TestContainer } from '@asciidocollab/testing';
import {
  verifyDatabaseCredentials,
  DatabasePasswordMissingError,
  DATABASE_PASSWORD_MISSING_MESSAGE,
} from '../../../src/persistence/database/database-credentials';

describe('verifyDatabaseCredentials against a PostgreSQL that asks for a SCRAM password', () => {
  let testContext: TestContainer | undefined;
  const sockets: Socket[] = [];
  const clients: PrismaClient[] = [];

  /** A client for `url` whose sockets the test can close itself, since the driver leaves a refused one open. */
  function clientFor(url: string): PrismaClient {
    const client = new PrismaClient({
      adapter: new PrismaPg({
        connectionString: url,
        stream: () => {
          const socket = new Socket();
          sockets.push(socket);
          return socket;
        },
      }),
    });
    clients.push(client);
    return client;
  }

  function urlWith(credentials: string): string {
    const container = testContext!.container;
    return `postgresql://${credentials}@${container.getHost()}:${container.getMappedPort(5432)}/test`;
  }

  beforeAll(async () => {
    testContext = await startTestContainer();
  });

  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.destroy();
    for (const client of clients.splice(0)) await client.$disconnect();
  });

  afterAll(async () => {
    await stopTestContainer(testContext);
  });

  it('refuses a URL with no password, saying where the password goes', async () => {
    const previous = process.env.PGPASSWORD;
    delete process.env.PGPASSWORD;
    try {
      const check = verifyDatabaseCredentials(clientFor(urlWith('test')));
      await expect(check).rejects.toBeInstanceOf(DatabasePasswordMissingError);
      await expect(check).rejects.toThrow(DATABASE_PASSWORD_MISSING_MESSAGE);
    } finally {
      if (previous !== undefined) process.env.PGPASSWORD = previous;
    }
  });

  it('refuses a URL with an empty password', async () => {
    await expect(verifyDatabaseCredentials(clientFor(urlWith('test:')))).rejects.toBeInstanceOf(DatabasePasswordMissingError);
  });

  it('passes a URL with the password', async () => {
    await expect(verifyDatabaseCredentials(clientFor(urlWith('test:test')))).resolves.toBeUndefined();
  });

  it('leaves any other failure, such as a wrong password, to the service', async () => {
    await expect(verifyDatabaseCredentials(clientFor(urlWith('test:wrong')))).resolves.toBeUndefined();
  });
});
