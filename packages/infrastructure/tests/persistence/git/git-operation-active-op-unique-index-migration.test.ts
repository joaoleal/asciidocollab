import { readFileSync } from 'fs';
import path from 'path';

/**
 * Regression coverage for the `GitOperation_one_active_per_project` partial-unique index migration
 * (see the async-INITIALIZE self-deadlock fix in `prisma-git-operation.repository.ts`'s `withGuard`).
 * The index cannot be expressed in Prisma's schema DSL, so it lives as hand-authored raw SQL in the
 * initial migration rather than something a schema diff could regenerate — this guards against that
 * file drifting from the statement `withGuard`'s async path relies on, or being accidentally
 * emptied/reworded during a future edit.
 */
const migrationFilePath = path.join(
  __dirname,
  '../../../../db/prisma/migrations/0_init/migration.sql',
);

const capturedFilePath = path.join(
  __dirname,
  '../../../src/persistence/git/git-operation-active-op-unique-index.sql',
);

const INDEX_STATEMENT_HEAD = 'CREATE UNIQUE INDEX IF NOT EXISTS "GitOperation_one_active_per_project"';

/**
 * Extracts the single-flight `CREATE UNIQUE INDEX …;` statement from a `.sql` file's contents —
 * just that statement, up to and including its terminating semicolon, since the initial migration
 * holds many other statements around it.
 */
function extractCreateIndexStatement(sql: string): string {
  const startIndex = sql.indexOf(INDEX_STATEMENT_HEAD);
  if (startIndex === -1) throw new Error('GitOperation_one_active_per_project statement not found');
  const endIndex = sql.indexOf(';', startIndex);
  if (endIndex === -1) throw new Error('GitOperation_one_active_per_project statement is not terminated');
  return sql.slice(startIndex, endIndex + 1).trim();
}

describe('GitOperation_one_active_per_project migration', () => {
  it('contains the exact partial-unique index statement the async withGuard path relies on', () => {
    const migrationSql = readFileSync(migrationFilePath, 'utf8');

    expect(migrationSql).toContain(INDEX_STATEMENT_HEAD);
    expect(migrationSql).toContain('ON "GitOperation" ("projectId")');
    expect(migrationSql).toContain(`WHERE "state" IN ('QUEUED', 'RUNNING', 'AWAITING_CONFLICT')`);
  });

  it('matches the statement captured alongside the Prisma adapter', () => {
    const migrationSql = readFileSync(migrationFilePath, 'utf8');
    const capturedSql = readFileSync(capturedFilePath, 'utf8');

    expect(extractCreateIndexStatement(migrationSql)).toBe(extractCreateIndexStatement(capturedSql));
  });
});
