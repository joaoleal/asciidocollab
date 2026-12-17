import type { Logger } from 'pino';

/** Structured details of a collaboration connection denial — actor (if known), resource, reason. */
export interface CollabConnectionDenial {
  /** The authenticated user id, omitted when the denial happens before authentication. */
  actor?: string;
  /** The room/document the connection targeted. */
  resource: string;
  /** A short machine-readable reason, such as `origin_not_allowed` or `max_connections_exceeded`. */
  reason: string;
  /** The class of the error behind it, when there was one. */
  errorClass?: string;
}

/**
 * Audits a collaboration WebSocket connection denial (Security Constitution §Audit) in one
 * consistent shape, never logging the session cookie or other secrets. `actor` is dropped from the
 * output when undefined, such as origin/auth failures that occur before the user is authenticated.
 *
 * @param logger - Receives the audit record.
 * @param denial - Who was turned away from what, and why.
 * @param repeated - True for a denial that is logged already: a refused browser keeps asking, and its
 *   repeats go to debug level.
 */
export function logCollabConnectionDenial(logger: Logger, denial: CollabConnectionDenial, repeated = false): void {
  const { actor, resource, reason, errorClass } = denial;
  const record = { actor, resource, reason, ...(errorClass !== undefined && { errorClass }) };
  if (repeated) logger.debug(record, 'collab connection rejected');
  else logger.warn(record, 'collab connection rejected');
}
