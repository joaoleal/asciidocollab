import type { AgentInstanceMode } from '@asciidocollab/primitives';
import { AUDIT_AGENT_INSTANCE_SETTING_CHANGED } from '../../audit-actions';
import { PermissionDeniedError } from '../../errors/common/permission-denied';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { Logger } from '../../ports/observability/logger';
import type { UserRepository } from '../../ports/user/user.repository';
import type { AgentInstanceDefaults, InstanceAgentSettings } from '../../services/instance-agent-settings';
import type { RequestContext } from '../../types/request-context';
import type { Result } from '../../types/result';
import type { StopAgentWork } from '../../services/stop-agent-work';
import type { UserId } from '../../value-objects/ids/user-id';
import { recordAuditSuccess, recordAuthorizationDenial } from '../audit-recording';

/** The resource type recorded on the instance setting's audit entries. */
const RESOURCE = 'SystemSetting';

/** The instance's agent settings as administrators see and change them. */
export interface InstanceAgentSettingsView {
  /** Whether agents work on the instance at all. */
  readonly mode: AgentInstanceMode;
  /** Whether agent applications may register themselves (each still waits for approval). */
  readonly clientSelfRegistration: boolean;
  /** The effective limits, quotas, lifetimes and thresholds. */
  readonly defaults: AgentInstanceDefaults;
}

/** An administrator's change; omitted fields stay. */
export interface InstanceAgentSettingsChange {
  /** New mode. */
  readonly mode?: AgentInstanceMode;
  /** New self-registration switch. */
  readonly clientSelfRegistration?: boolean;
  /** Limits to override. */
  readonly defaults?: Partial<AgentInstanceDefaults>;
}

/** The stores and services the instance setting use cases read and change. */
export interface InstanceAgentSettingsDependencies {
  /** The settings over the system settings table. */
  readonly settings: InstanceAgentSettings;
  /** Users, for the administrator flag. */
  readonly users: Pick<UserRepository, 'findById'>;
  /** What agents have open, all ended when agents are turned off. */
  readonly work: Pick<StopAgentWork, 'stop'>;
  /** The audit log. */
  readonly auditLogs: AuditLogRepository;
  /** Sink for an audit that could not be written. */
  readonly logger?: Logger;
}

/**
 * Refuses anyone who is not an instance administrator, recording the refusal.
 *
 * @param dependencies - Users and the audit log.
 * @param actorId - The signed-in user.
 * @param context - Request origin, recorded with a refusal.
 * @returns Null for an administrator, or the refusal.
 */
async function requireAdministrator(
  dependencies: Pick<InstanceAgentSettingsDependencies, 'users' | 'auditLogs' | 'logger'>,
  actorId: UserId,
  context: RequestContext | undefined,
): Promise<PermissionDeniedError | null> {
  const actor = await dependencies.users.findById(actorId);
  if (actor?.isAdmin === true) return null;
  await recordAuthorizationDenial(
    dependencies.auditLogs,
    { actorId, projectId: null, resourceType: RESOURCE, resourceId: 'agents', reason: 'not_an_administrator', context },
    dependencies.logger,
  );
  return new PermissionDeniedError('Permission denied', RESOURCE, 'agents', 'not_admin');
}

/**
 * Reads the current settings.
 *
 * @param settings - Source of the stored mode, switch and limits.
 * @returns The mode, the self-registration switch and the limits as the admin page shows them.
 */
async function view(settings: InstanceAgentSettings): Promise<InstanceAgentSettingsView> {
  return {
    mode: await settings.mode(),
    clientSelfRegistration: await settings.clientSelfRegistration(),
    defaults: await settings.defaults(),
  };
}

/** Reads the instance's agent settings, for administrators. */
export class GetInstanceAgentSettingsUseCase {
  /**
   * @param dependencies - The settings and the administrator check.
   */
  constructor(private readonly dependencies: InstanceAgentSettingsDependencies) {}

  /**
   * Reads the settings.
   *
   * @param actorId - The signed-in user.
   * @param context - Request origin, recorded with a refusal.
   * @returns The settings, or a refusal for anyone but an administrator.
   * @throws {Error} Only on a storage failure.
   */
  async execute(actorId: UserId, context?: RequestContext): Promise<Result<InstanceAgentSettingsView, PermissionDeniedError>> {
    const denied = await requireAdministrator(this.dependencies, actorId, context);
    if (denied !== null) return { success: false, error: denied };
    return { success: true, value: await view(this.dependencies.settings) };
  }
}

/**
 * Changes the instance's agent settings. Turning agents off closes every agent stream on this server
 * at once (streams elsewhere close at their next re-check); every request after the change sees it.
 */
export class UpdateInstanceAgentSettingsUseCase {
  /**
   * @param dependencies - The settings, the administrator check, what agents have open and the audit log.
   */
  constructor(private readonly dependencies: InstanceAgentSettingsDependencies) {}

  /**
   * Applies the change.
   *
   * @param actorId - The signed-in administrator.
   * @param change - The fields to change.
   * @param context - Request origin, recorded in the audit.
   * @returns The settings now in force, or a refusal for anyone but an administrator.
   * @throws {ValidationError} If a limit is out of range; nothing is stored then.
   * @throws {Error} Only on a storage failure otherwise.
   */
  async execute(
    actorId: UserId,
    change: InstanceAgentSettingsChange,
    context?: RequestContext,
  ): Promise<Result<InstanceAgentSettingsView, PermissionDeniedError>> {
    const { settings, work, auditLogs, logger } = this.dependencies;
    const denied = await requireAdministrator(this.dependencies, actorId, context);
    if (denied !== null) return { success: false, error: denied };
    const before = await settings.mode();
    // Limits first: they are the only part that can be refused, so a refusal changes nothing.
    if (change.defaults !== undefined) await settings.setDefaults(change.defaults);
    if (change.clientSelfRegistration !== undefined) await settings.setClientSelfRegistration(change.clientSelfRegistration);
    if (change.mode !== undefined) await settings.setMode(change.mode);
    if (change.mode === 'off') await work.stop({ kind: 'all' }, 'instance_setting');
    await recordAuditSuccess(
      auditLogs,
      {
        actorId,
        projectId: null,
        action: AUDIT_AGENT_INSTANCE_SETTING_CHANGED,
        resourceType: RESOURCE,
        resourceId: 'agents',
        metadata: {
          ...(change.mode === undefined ? {} : { mode: { from: before, to: change.mode } }),
          ...(change.clientSelfRegistration === undefined ? {} : { clientSelfRegistration: change.clientSelfRegistration }),
          ...(change.defaults === undefined ? {} : { defaults: { ...change.defaults } }),
        },
        context,
      },
      logger,
    );
    return { success: true, value: await view(settings) };
  }
}
