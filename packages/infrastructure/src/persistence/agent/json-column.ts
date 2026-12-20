import type { Prisma } from '@prisma/client';
import type { JsonObject, JsonValue } from '@asciidocollab/domain';

/**
 * Reads a stored JSON column back into the domain's JSON type, checking every level.
 *
 * @param value - What Prisma read from the JSON column.
 * @returns The same value, typed.
 */
export function fromJsonColumn(value: Prisma.JsonValue): JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (Array.isArray(value)) return value.map((entry) => fromJsonColumn(entry));
  return fromJsonObjectColumn(value, 'JSON value');
}

/**
 * Reads a stored JSON column that must hold an object.
 *
 * @param value - What Prisma read from the JSON column.
 * @param column - The column name, for the error message.
 * @returns The object, typed.
 * @throws {Error} When the column holds anything but an object.
 */
export function fromJsonObjectColumn(value: Prisma.JsonValue, column: string): JsonObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${column} must hold an object`);
  const object: Record<string, JsonValue> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined) object[key] = fromJsonColumn(entry);
  }
  return object;
}
