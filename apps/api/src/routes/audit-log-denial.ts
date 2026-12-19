import type { FastifyBaseLogger } from 'fastify';

/** Structured details of an authorization denial — actor, resource, reason; never secrets. */
export interface AuthorizationDenial {
  /** The authenticated user id that was denied, or undefined when unknown. */
  actor: string | undefined;
  /** The resource the actor was denied, such as a room name or `projects/:id/files/:id`. */
  resource: string;
  /** A short machine-readable reason, such as `not_a_member` or `cross_project`. */
  reason: string;
}

/**
 * Audits an authorization denial (Security Constitution §Audit): logs the actor, resource,
 * and reason in one consistent shape and never includes the session cookie or other secrets.
 * Centralized so the audit contract is enforced identically everywhere it is emitted.
 *
 * @param log - Receives the audit record.
 * @param denial - Who was denied what, and why.
 * @param repeated - True for a denial that is logged already, such as a browser asking again for a
 *   session it was refused; its repeats go to debug level.
 */
export function logAuthorizationDenial(log: FastifyBaseLogger, denial: AuthorizationDenial, repeated = false): void {
  const record = { actor: denial.actor, resource: denial.resource, reason: denial.reason };
  if (repeated) log.debug(record, 'collab authorization denied');
  else log.warn(record, 'collab authorization denied');
}
