/**
 * Narrowing helpers for reading untrusted webhook JSON without type assertions: every accessor
 * returns undefined rather than throwing when the payload is not shaped as expected.
 */

/**
 * @param value - Any parsed JSON value.
 * @returns Whether it is a plain JSON object.
 */
export function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * @param rawBody - The delivery's raw body.
 * @returns The parsed JSON object, or undefined when the body is not a JSON object.
 */
export function parseJsonObject(rawBody: Uint8Array): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(rawBody));
    return isJsonObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * @param object - A JSON object, or undefined.
 * @param key - The member to read.
 * @returns The member when it is a non-empty string, otherwise undefined.
 */
export function stringMember(object: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = object?.[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * @param object - A JSON object, or undefined.
 * @param key - The member to read.
 * @returns The member when it is a JSON object, otherwise undefined.
 */
export function objectMember(object: Record<string, unknown> | undefined, key: string): Record<string, unknown> | undefined {
  const value = object?.[key];
  return isJsonObject(value) ? value : undefined;
}

/**
 * @param object - A JSON object, or undefined.
 * @param key - The member to read.
 * @returns The JSON objects in the member when it is an array (non-objects dropped), otherwise undefined.
 */
export function objectArrayMember(
  object: Record<string, unknown> | undefined,
  key: string,
): Record<string, unknown>[] | undefined {
  const value = object?.[key];
  return Array.isArray(value) ? value.filter(isJsonObject) : undefined;
}
