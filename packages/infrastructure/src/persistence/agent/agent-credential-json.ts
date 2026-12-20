import type { Prisma } from '@prisma/client';
import { ProjectId } from '@asciidocollab/domain';
import type { AgentConsentedAccess, AgentDeviceRequest } from '@asciidocollab/domain';
import { isAgentScope, isAgentTokenAudience } from '@asciidocollab/primitives';
import type { AgentScope, AgentTokenAudience } from '@asciidocollab/primitives';

/**
 * Reads the column as an object.
 *
 * @param value - The stored JSON.
 * @param column - The column name, for the error.
 * @returns The column narrowed to a JSON object.
 * @throws {Error} When the column holds anything else.
 */
function objectOf(value: Prisma.JsonValue, column: string): Prisma.JsonObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${column} must hold an object`);
  return value;
}

/**
 * Reads an array of strings.
 *
 * @param value - The stored member.
 * @param name - The member name, for the error.
 * @returns Every entry, each checked to be a string.
 * @throws {Error} When the member is not an array of strings.
 */
function strings(value: Prisma.JsonValue | undefined, name: string): string[] {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string')) {
    throw new Error(`${name} must be an array of strings`);
  }
  return value.filter((entry): entry is string => typeof entry === 'string');
}

/**
 * Reads stored scopes.
 *
 * @param value - The stored member.
 * @returns The entries, each checked against the published scopes.
 * @throws {Error} When one is not a scope.
 */
function scopes(value: Prisma.JsonValue | undefined): AgentScope[] {
  return strings(value, 'scopes').map((scope) => {
    if (!isAgentScope(scope)) throw new Error(`Unknown stored agent scope: ${scope}`);
    return scope;
  });
}

/**
 * Writes what a user consented to.
 *
 * @param access - Scopes, projects, patterns and expiry the user approved.
 * @returns A plain object with ids as strings and the expiry as ISO text.
 */
export function consentedAccessToJson(access: AgentConsentedAccess): Prisma.InputJsonObject {
  return {
    scopes: [...access.scopes],
    projectIds: access.projectIds.map((projectId) => projectId.value),
    pathPatterns: [...access.pathPatterns],
    expiresAt: access.expiresAt.toISOString(),
  };
}

/**
 * Reads what a user consented to.
 *
 * @param value - The stored column.
 * @returns The scopes, project ids, patterns and expiry, each validated.
 * @throws {Error} When the column is malformed.
 */
export function consentedAccessFromJson(value: Prisma.JsonValue): AgentConsentedAccess {
  const object = objectOf(value, 'requested');
  const expiresAt = object.expiresAt;
  if (typeof expiresAt !== 'string') throw new Error('requested.expiresAt must be a string');
  return {
    scopes: scopes(object.scopes),
    projectIds: strings(object.projectIds, 'projectIds').map((id) => ProjectId.create(id)),
    pathPatterns: strings(object.pathPatterns, 'pathPatterns'),
    expiresAt: new Date(expiresAt),
  };
}

/**
 * Writes what a headless agent asked for.
 *
 * @param request - Scopes, projects, patterns, lifetime and audience the agent asked for.
 * @returns A plain object with project ids as strings.
 */
export function deviceRequestToJson(request: AgentDeviceRequest): Prisma.InputJsonObject {
  return {
    scopes: [...request.scopes],
    projectIds: request.projectIds.map((projectId) => projectId.value),
    pathPatterns: [...request.pathPatterns],
    expiresInSeconds: request.expiresInSeconds,
    resource: request.resource,
  };
}

/**
 * Reads what a headless agent asked for.
 *
 * @param value - The stored column.
 * @returns The scopes, projects, patterns, lifetime and audience, each validated.
 * @throws {Error} When the column is malformed.
 */
export function deviceRequestFromJson(value: Prisma.JsonValue): AgentDeviceRequest {
  const object = objectOf(value, 'requested');
  const expiresInSeconds = object.expiresInSeconds;
  if (expiresInSeconds !== null && typeof expiresInSeconds !== 'number') {
    throw new Error('requested.expiresInSeconds must be a number or null');
  }
  const resource: unknown = object.resource;
  if (!isAgentTokenAudience(resource)) throw new Error('requested.resource must be an audience');
  const audience: AgentTokenAudience = resource;
  return {
    scopes: scopes(object.scopes),
    projectIds: strings(object.projectIds, 'projectIds').map((id) => ProjectId.create(id)),
    pathPatterns: strings(object.pathPatterns, 'pathPatterns'),
    expiresInSeconds: expiresInSeconds ?? null,
    resource: audience,
  };
}
