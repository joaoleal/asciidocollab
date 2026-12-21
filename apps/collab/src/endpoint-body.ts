import { ProjectId, YjsStateId, type LiveDocumentKey } from '@asciidocollab/domain';

/** @file What the internal endpoints of the live side share: reading JSON bodies and writing answers. */

/** An answer to write to the caller. */
export interface EndpointAnswer {
  /** HTTP status. */
  status: number;
  /** JSON body. */
  body: Record<string, unknown>;
}

/** The form of every id on the wire. */
export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** The form of an anchor on the wire. */
export const BASE64_REGEX = /^[A-Za-z0-9+/]+={0,2}$/;

/** The answer to a body that cannot be read. */
export const INVALID: EndpointAnswer = { status: 400, body: { error: 'Invalid body' } };

/**
 * Tells whether a value is a JSON object.
 *
 * @param value - Anything parsed from JSON.
 * @returns True for a non-null object that is no list.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Tells whether a value is a whole number from zero.
 *
 * @param value - Anything parsed from JSON.
 * @returns True for a non-negative safe integer.
 */
export function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Parses a request body.
 *
 * @param raw - The raw request body.
 * @returns The JSON object, or null when it is none.
 */
export function parseJson(raw: string): Record<string, unknown> | null {
  try {
    const json: unknown = JSON.parse(raw);
    return isRecord(json) ? json : null;
  } catch {
    return null;
  }
}

/**
 * Reads each entry of a list.
 *
 * @param value - The JSON list.
 * @param parse - Reads one entry, null when malformed.
 * @returns The entries, or null when it is no list or one entry is malformed.
 */
export function parseList<T>(value: unknown, parse: (entry: unknown) => T | null): T[] | null {
  if (!Array.isArray(value)) return null;
  const parsed: T[] = [];
  for (const entry of value) {
    const item = parse(entry);
    if (item === null) return null;
    parsed.push(item);
  }
  return parsed;
}

/**
 * Reads which document a request is about.
 *
 * @param body - The parsed request.
 * @returns The document, or null when an id is malformed.
 */
export function parseDocument({ projectId, yjsStateId }: Record<string, unknown>): LiveDocumentKey | null {
  if (typeof projectId !== 'string' || !UUID_REGEX.test(projectId)) return null;
  if (typeof yjsStateId !== 'string' || !UUID_REGEX.test(yjsStateId)) return null;
  return { projectId: ProjectId.create(projectId), yjsStateId: YjsStateId.create(yjsStateId) };
}

/**
 * Encodes an anchor for the wire.
 *
 * @param bytes - The packed relative positions.
 * @returns Base64 text.
 */
export function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}
