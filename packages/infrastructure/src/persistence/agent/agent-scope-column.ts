import type { AgentScope as AgentScopeColumn } from '@prisma/client';
import { AGENT_SCOPES } from '@asciidocollab/primitives';
import type { AgentScope } from '@asciidocollab/primitives';

/** The database spelling of each scope: Prisma enum names cannot hold a colon, so the column maps them. */
const TO_COLUMN: Readonly<Record<AgentScope, AgentScopeColumn>> = {
  'projects:read': 'PROJECTS_READ',
  'files:read': 'FILES_READ',
  'review:read': 'REVIEW_READ',
  'review:write': 'REVIEW_WRITE',
  'files:write': 'FILES_WRITE',
  'files:create': 'FILES_CREATE',
  'files:delete': 'FILES_DELETE',
  'git:read': 'GIT_READ',
  'git:commit': 'GIT_COMMIT',
};

const FROM_COLUMN: ReadonlyMap<AgentScopeColumn, AgentScope> = new Map(
  AGENT_SCOPES.map((scope): [AgentScopeColumn, AgentScope] => [TO_COLUMN[scope], scope]),
);

/**
 * Converts a scope to its column value.
 *
 * @param scope - The delegated scope as the domain spells it.
 * @returns The Prisma enum member that stores it.
 */
export function toScopeColumn(scope: AgentScope): AgentScopeColumn {
  return TO_COLUMN[scope];
}

/**
 * Converts a column value back to the scope string the domain validates.
 *
 * @param column - The stored Prisma enum member.
 * @returns The scope as the domain spells it.
 * @throws {Error} When the column holds a member with no scope, which a schema drift would cause.
 */
export function fromScopeColumn(column: AgentScopeColumn): string {
  const scope = FROM_COLUMN.get(column);
  if (scope === undefined) throw new Error(`Unknown agent scope column: ${column}`);
  return scope;
}
