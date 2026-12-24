/**
 * @file Tells an agent what its user, or a project's owner, changed about its access since it was last told.
 * Access is read on every request and never kept in a token, so an agent that goes on working would only
 * find out by being refused, or never learn that it may do more.
 */
import { AGENT_SCOPE_WORDS } from '@asciidocollab/shared';

/** What an agent may do, as `/me` tells it. */
export interface GrantAccess {
  /** Which state of the grant this is; another one may differ in what follows. */
  readonly version: string;
  /** Its permissions, such as `files:read`. */
  readonly scopes: readonly string[];
  /** The ids of the projects it works in. */
  readonly projects: readonly string[];
  /** The paths it is limited to; empty for whole projects. */
  readonly pathPatterns: readonly string[];
  /** When it ends, ISO 8601. */
  readonly expiresAt: string;
}

/** The header every answer of the agent interface names the grant's state in. */
export const ACCESS_VERSION_HEADER = 'agent-access';

/** Most added projects named; further ones are counted. */
export const MOST_PROJECTS_NAMED = 5;

/**
 * Says permissions in words, with the name a refusal gives each.
 *
 * @param scopes - The permissions.
 * @returns For example `edit files directly (files:write)`.
 */
function inWords(scopes: readonly string[]): string {
  return scopes
    .map((scope) => {
      const words = Object.entries(AGENT_SCOPE_WORDS).find(([name]) => name === scope)?.[1];
      return words === undefined ? scope : `${words.charAt(0).toLowerCase()}${words.slice(1)} (${scope})`;
    })
    .join('; ');
}

/**
 * Lists the projects an agent was given since a state of its access.
 *
 * @param before - What it was last told.
 * @param after - What it may do now.
 * @returns Their ids.
 */
export function addedProjects(before: GrantAccess, after: GrantAccess): string[] {
  return after.projects.filter((id) => !before.projects.includes(id));
}

/**
 * Words what changed about an agent's access.
 *
 * @param before - What it was last told.
 * @param after - What it may do now.
 * @param names - Names of added projects, by id; one without a name is given by its id.
 * @returns The notice, or null when nothing it may do changed.
 */
export function accessNotice(before: GrantAccess, after: GrantAccess, names: ReadonlyMap<string, string>): string | null {
  const sentences: string[] = [];
  const gained = after.scopes.filter((scope) => !before.scopes.includes(scope));
  const lost = before.scopes.filter((scope) => !after.scopes.includes(scope));
  if (gained.length > 0) sentences.push(`You may now ${inWords(gained)}.`);
  if (lost.length > 0) sentences.push(`You may no longer ${inWords(lost)}.`);
  const added = addedProjects(before, after);
  if (added.length > 0) {
    const named = added.slice(0, MOST_PROJECTS_NAMED).map((id) => {
      const name = names.get(id);
      return name === undefined ? id : `${JSON.stringify(name)} (${id})`;
    });
    const more = added.length > named.length ? ` and ${added.length - named.length} more, which list_projects names` : '';
    sentences.push(`You now also work in ${named.join(', ')}${more}.`);
  }
  const left = before.projects.filter((id) => !after.projects.includes(id));
  if (left.length > 0) sentences.push(`You no longer work in ${left.length === 1 ? `project ${left[0]}` : `${left.length} projects`}.`);
  if ([...before.pathPatterns].toSorted().join('\n') !== [...after.pathPatterns].toSorted().join('\n')) {
    sentences.push(
      after.pathPatterns.length === 0
        ? 'You are no longer limited to some paths.'
        : `You are now limited to these paths: ${after.pathPatterns.join(', ')}.`,
    );
  }
  if (before.expiresAt !== after.expiresAt) sentences.push(`Your access now ends at ${after.expiresAt}.`);
  return sentences.length === 0 ? null : `Your access changed. ${sentences.join(' ')} What a project allows agents still applies.`;
}
