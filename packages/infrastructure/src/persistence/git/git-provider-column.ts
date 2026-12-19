import type { GitProvider as GitProviderColumn } from '@prisma/client';
import { GitProvider } from '@asciidocollab/domain';

/**
 * Domain provider name → the `GitProvider` enum value stored in its column. Explicit in both
 * directions (never derived by case-folding) because the stored names do not all fold to the domain
 * ones — `bitbucket-datacenter` is stored as `BITBUCKET_DATACENTER`.
 */
const COLUMN_BY_PROVIDER: Readonly<Record<string, GitProviderColumn>> = {
  github: 'GITHUB',
  gitlab: 'GITLAB',
  bitbucket: 'BITBUCKET',
  'bitbucket-datacenter': 'BITBUCKET_DATACENTER',
};

/**
 * Maps a domain provider onto the value stored in a `GitProvider` column.
 *
 * @param provider - The validated domain provider.
 * @returns The stored enum value.
 * @throws {Error} When the domain gained a provider the schema has no value for — a programming
 *   error caught by the mapping tests, never a user-reachable path.
 */
export function toGitProviderColumn(provider: GitProvider): GitProviderColumn {
  const column = COLUMN_BY_PROVIDER[provider.value];
  if (column === undefined) throw new Error(`No GitProvider column value for provider "${provider.value}"`);
  return column;
}

/**
 * Maps a stored `GitProvider` column value back onto the domain provider.
 *
 * @param column - The stored enum value.
 * @returns The domain provider it represents.
 * @throws {Error} When the column holds a value no domain provider maps to (schema/domain drift).
 */
export function fromGitProviderColumn(column: string): GitProvider {
  const entry = Object.entries(COLUMN_BY_PROVIDER).find(([, value]) => value === column);
  if (entry === undefined) throw new Error(`Unknown stored GitProvider value "${column}"`);
  return GitProvider.create(entry[0]);
}
