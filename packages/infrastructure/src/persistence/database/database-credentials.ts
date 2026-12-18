/**
 * What the PostgreSQL driver says when the server asks for a SCRAM password and the connection has
 * none (no password in the URL, no `PGPASSWORD`, no `.pgpass` entry), or an empty one.
 */
const MISSING_SCRAM_PASSWORD = /SASL: SCRAM-SERVER-FIRST-MESSAGE: client password must be a (?:non-empty )?string/;

/** The clear sentence a service stops with when the database asks for a password it was not given. */
export const DATABASE_PASSWORD_MISSING_MESSAGE =
  'The database asks for a password, and ASCIIDOCOLLAB_DATABASE_URL gives none. Put it in the URL ' +
  '(postgresql://user:password@host:5432/database) or in PGPASSWORD.';

/**
 * Stops a service whose database connection carries no password the server will accept.
 *
 * Without it the service would not only fail every query: the driver (pg 8.22) leaves the refused
 * socket open, so the process no longer exits when it is told to stop.
 */
export class DatabasePasswordMissingError extends Error {
  /** Creates the error with {@link DATABASE_PASSWORD_MISSING_MESSAGE}. */
  constructor() {
    super(DATABASE_PASSWORD_MISSING_MESSAGE);
    this.name = 'DatabasePasswordMissingError';
  }
}

/** The one query the check sends; a Prisma client has it. */
export interface DatabaseProbe {
  /**
   * Runs a raw query.
   *
   * @param query - The SQL text.
   * @returns What the database answered.
   * @throws {Error} Whatever the driver raises, including the refused password.
   */
  $queryRawUnsafe(query: string): Promise<unknown>;
}

/**
 * Asks the database for one trivial row at startup and refuses to go on when the server wanted a
 * password the connection could not give. Any other failure (a database that is down, say) is left to
 * the service's usual handling, so this check never stops a service the configuration does not break.
 *
 * @param database - The service's own database client.
 * @returns Once the database has answered, or failed for another reason.
 * @throws {DatabasePasswordMissingError} When the server asked for a password the connection lacks.
 */
export async function verifyDatabaseCredentials(database: DatabaseProbe): Promise<void> {
  try {
    await database.$queryRawUnsafe('SELECT 1');
  } catch (error) {
    if (error instanceof Error && MISSING_SCRAM_PASSWORD.test(error.message)) throw new DatabasePasswordMissingError();
  }
}
