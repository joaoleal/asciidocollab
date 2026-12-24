import { AUDIT_AGENT_GRANT_RESUMED } from '../../audit-actions';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { AgentGrantRepository } from '../../ports/agent/agent-grant.repository';
import type { ProjectEventPublisher } from '../../ports/events/project-event-publisher';
import type { Logger } from '../../ports/observability/logger';
import type { Clock } from '../../ports/time/clock';
import { announceAgentsChanged } from '../../services/announce-agents-changed';
import type { EndAgentGrant } from '../../services/end-agent-grant';
import type { InstanceAgentSettings } from '../../services/instance-agent-settings';
import { recordAuditSuccess } from '../audit-recording';

/** Milliseconds in a day. */
const DAY_MS = 86_400_000;

/** How many grants one sweep changed. */
export interface AgentGrantSweep {
  /** Grants revoked because they reached their expiry (`EXPIRED`). */
  readonly expired: number;
  /** Grants revoked because the agent did not use them for the idle period (`IDLE`). */
  readonly idle: number;
  /** Grants paused for their daily quota on an earlier UTC day, now resumed. */
  readonly resumed: number;
}

/** The stores and services a grant sweep touches. */
export interface SweepAgentGrantsDependencies {
  /** Grants. */
  readonly grants: AgentGrantRepository;
  /** Settles each revoked grant: credentials, streams, notice and audit. */
  readonly endAgentGrant: EndAgentGrant;
  /** Tells the people in a resumed grant's projects that their agents changed. */
  readonly events: ProjectEventPublisher;
  /** The idle period. */
  readonly settings: InstanceAgentSettings;
  /** The audit log, for resumed grants. */
  readonly auditLogs: AuditLogRepository;
  /** The time of the sweep. */
  readonly clock: Clock;
  /** Sink for an audit write that failed. */
  readonly logger?: Logger;
}

/**
 * Revokes grants that reached their expiry (`EXPIRED`) and grants unused for the instance's idle period
 * (`IDLE`, with an idle notice), each settled through `EndAgentGrant`; and resumes grants paused for their
 * daily quota once that UTC day has ended. Each change is atomic in the store, so two API processes
 * sweeping at once change and settle every grant once.
 */
export class SweepAgentGrantsUseCase {
  /**
   * @param deps - Grants, revocation, settings, audit and clock.
   */
  constructor(private readonly deps: SweepAgentGrantsDependencies) {}

  /**
   * Runs one sweep.
   *
   * @returns How many grants were expired, revoked for idleness and resumed.
   * @throws {Error} Only on a storage failure.
   */
  async execute(): Promise<AgentGrantSweep> {
    const now = this.deps.clock.now();
    const expired = await this.deps.grants.expireBefore(now);
    await this.deps.endAgentGrant.settleRevoked(expired, { actorId: null });
    const defaults = await this.deps.settings.defaults();
    const idle = await this.deps.grants.idleBefore(new Date(now.getTime() - defaults.idleRevokeDays * DAY_MS), now);
    await this.deps.endAgentGrant.settleRevoked(idle, { actorId: null, idleDays: defaults.idleRevokeDays });
    const startOfDay = new Date(Math.floor(now.getTime() / DAY_MS) * DAY_MS);
    const resumed = await this.deps.grants.resumeQuotaPausedBefore(startOfDay, now);
    announceAgentsChanged(this.deps.events, resumed);
    for (const grant of resumed) {
      await recordAuditSuccess(
        this.deps.auditLogs,
        {
          actorId: null,
          projectId: null,
          action: AUDIT_AGENT_GRANT_RESUMED,
          resourceType: 'AgentGrant',
          resourceId: grant.id.value,
          metadata: { reason: 'QUOTA', userId: grant.userId.value, agentClientId: grant.agentClientId.value },
        },
        this.deps.logger,
      );
    }
    return { expired: expired.length, idle: idle.length, resumed: resumed.length };
  }
}
