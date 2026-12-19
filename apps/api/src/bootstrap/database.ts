import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { verifyDatabaseCredentials } from '@asciidocollab/infrastructure';

/**
 * Opens the API's database client and checks, before the server starts, that the database accepts
 * the connection's credentials.
 *
 * @param databaseUrl - The PostgreSQL connection URL.
 * @returns The connected client.
 * @throws {DatabasePasswordMissingError} When the database asks for a password the URL does not
 *   give; the driver would otherwise keep the refused socket open and the process would not stop.
 */
export async function openDatabase(databaseUrl: string): Promise<PrismaClient> {
  const prisma = new PrismaClient({ adapter: new PrismaPg(databaseUrl) });
  await verifyDatabaseCredentials(prisma);
  return prisma;
}
