import { PermissionDeniedError } from '../../errors/common/permission-denied';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { Logger } from '../../ports/observability/logger';
import type { UserRepository } from '../../ports/user/user.repository';
import type { RequestContext } from '../../types/request-context';
import type { UserId } from '../../value-objects/ids/user-id';
import { recordAuthorizationDenial } from '../audit-recording';

/** What the administrator check reads and writes. */
export interface AdministratorCheckDependencies {
  /** Users, for the administrator flag as it is stored now. */
  readonly users: Pick<UserRepository, 'findById'>;
  /** The audit log, for a refusal. */
  readonly auditLogs: AuditLogRepository;
  /** Sink for an audit that could not be written. */
  readonly logger?: Logger;
}

/**
 * Refuses anyone who is not an instance administrator, recording the refusal.
 *
 * @param dependencies - Users and the audit log.
 * @param actor - Who asks.
 * @param actor.actorId - The signed-in user.
 * @param actor.context - Request origin, recorded with a refusal.
 * @param resource - What they asked for.
 * @param resource.type - Its kind.
 * @param resource.id - Its id, or a name for a collection.
 * @returns Null for an administrator, or the refusal.
 */
export async function requireAdministrator(
  dependencies: AdministratorCheckDependencies,
  { actorId, context }: { readonly actorId: UserId; readonly context?: RequestContext },
  resource: { readonly type: string; readonly id: string },
): Promise<PermissionDeniedError | null> {
  const actor = await dependencies.users.findById(actorId);
  if (actor?.isAdmin === true) return null;
  await recordAuthorizationDenial(
    dependencies.auditLogs,
    { actorId, projectId: null, resourceType: resource.type, resourceId: resource.id, reason: 'not_an_administrator', context },
    dependencies.logger,
  );
  return new PermissionDeniedError('Permission denied', resource.type, resource.id, 'not_admin');
}
