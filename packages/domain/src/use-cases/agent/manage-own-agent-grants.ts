import type { AgentGrantState } from '@asciidocollab/primitives';
import { AUDIT_AGENT_GRANT_RESUMED } from '../../audit-actions';
import type { AgentGrant } from '../../entities/agent/agent-grant';
import { ProjectAgentPolicy } from '../../entities/agent/project-agent-policy';
import { AgentGrantNotFoundError } from '../../errors/agent/agent-grant-not-found';
import { AgentGrantsChangedError } from '../../errors/agent/agent-grants-changed';
import type { AgentStateTransitionError } from '../../errors/agent/agent-state-transition';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { AgentGrantRepository } from '../../ports/agent/agent-grant.repository';
import { utcDay, type AgentUsageRepository } from '../../ports/agent/agent-usage.repository';
import type { ProjectAgentPolicyRepository } from '../../ports/agent/project-agent-policy.repository';
import type { ProjectEventPublisher } from '../../ports/events/project-event-publisher';
import type { Logger } from '../../ports/observability/logger';
import type { ProjectRepository } from '../../ports/project/project.repository';
import type { Clock } from '../../ports/time/clock';
import { announceAgentsChanged } from '../../services/announce-agents-changed';
import { changeAgentGrant } from '../../services/change-agent-grant';
import type { EndAgentGrant } from '../../services/end-agent-grant';
import type { InstanceAgentSettings } from '../../services/instance-agent-settings';
import type { RequestContext } from '../../types/request-context';
import type { Result } from '../../types/result';
import { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { recordAuditSuccess } from '../audit-recording';
import { keyedPage } from './keyed-page';
import { AGENT_PAGE_MAX } from './list-granted-projects';

/** Clamps a requested page size to between one and the listing maximum. */
function pageSize(limit: number): number {
  return Math.max(1, Math.min(limit, AGENT_PAGE_MAX));
}

/** The stores a user's own agent grants are read and changed through. */
export interface OwnAgentGrantsDependencies {
  /** The grants. */
  readonly grants: Pick<AgentGrantRepository, 'findById' | 'listForUser' | 'change'>;
  /** Agent names. */
  readonly clients: Pick<AgentClientRepository, 'findById'>;
  /** Project names. */
  readonly projects: Pick<ProjectRepository, 'findById'>;
  /** Owners' policies, for the policy filter. */
  readonly policies: Pick<ProjectAgentPolicyRepository, 'findByProject'>;
  /** The default policy for a project without one. */
  readonly settings: Pick<InstanceAgentSettings, 'defaults'>;
  /** Today's edits per grant. */
  readonly usage: Pick<AgentUsageRepository, 'usedOn'>;
  /** Pauses and revokes with their side effects: streams closed, tokens revoked, audit. */
  readonly endAgentGrant: Pick<EndAgentGrant, 'pause' | 'revoke' | 'revokeListed'>;
  /** Tells the people in a resumed grant's projects that their agents changed. */
  readonly events: ProjectEventPublisher;
  /** Where resumes are recorded. */
  readonly auditLogs: AuditLogRepository;
  /** Time for today's usage and transitions. */
  readonly clock: Clock;
  /** Warnings that must not fail a request. */
  readonly logger?: Logger;
}

/** One of the user's grants as the Connected agents section lists it. */
export interface OwnAgentGrant {
  /** The grant. */
  readonly grant: AgentGrant;
  /** The agent's registered name. */
  readonly agentName: string;
  /** How many projects the grant still covers. */
  readonly projectCount: number;
  /** Edits made today, UTC. */
  readonly editsToday: number;
}

/** Which grants the list shows: those in one state, or `CONNECTED` for every one not revoked. */
export type OwnGrantStateFilter = AgentGrantState | 'CONNECTED';

/** What the Connected agents list asks for. */
export interface ListOwnAgentGrantsInput {
  /** The signed-in user. */
  readonly userId: UserId;
  /** Case-insensitive part of the agent's name; empty for all. */
  readonly query: string;
  /** Only grants this filter lets through; null for every state. */
  readonly state: OwnGrantStateFilter | null;
  /** Only grants covering a project whose policy has this mode; null for any. */
  readonly policy: string | null;
  /** The previous page's `next` cursor, or null for the first page. */
  readonly after: string | null;
  /** Page size, capped at the listing maximum. */
  readonly limit: number;
}

/** One page of the user's grants, newest first. */
export interface OwnAgentGrantPage {
  /** The grants on the page. */
  readonly items: readonly OwnAgentGrant[];
  /** How many grants match across every page. */
  readonly total: number;
  /** The cursor the next page starts after, or null on the last page. */
  readonly next: string | null;
  /** How many match the search and policy, whatever the state filter: still connected, and revoked. */
  readonly counts: { readonly connected: number; readonly revoked: number };
}

/** One project of a grant. */
export interface OwnGrantProject {
  /** The project. */
  readonly id: ProjectId;
  /** Its name, or empty when it was deleted. */
  readonly name: string;
  /** When it left the grant, or null while covered. */
  readonly removedAt: Date | null;
}

/** A grant as the user was shown it, for revoking all of them. */
export interface ShownGrant {
  /** The grant id. */
  readonly id: string;
  /** Its last change, as shown. */
  readonly updatedAt: Date;
}

/** The shape of a grant id. */
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Finds one of the user's grants; another user's grant is answered as missing.
 *
 * @param grants - The grant store.
 * @param userId - The signed-in user.
 * @param grantId - The grant asked for.
 * @returns The grant, or not found.
 */
async function ownGrant(
  grants: Pick<AgentGrantRepository, 'findById'>,
  userId: UserId,
  grantId: AgentGrantId,
): Promise<Result<AgentGrant, AgentGrantNotFoundError>> {
  const grant = await grants.findById(grantId);
  if (grant === null || !grant.userId.equals(userId)) return { success: false, error: new AgentGrantNotFoundError() };
  return { success: true, value: grant };
}

/** Whether a state filter lets a grant through. */
function hasState(grant: AgentGrant, filter: OwnGrantStateFilter | null): boolean {
  if (filter === null) return true;
  return filter === 'CONNECTED' ? grant.state !== 'REVOKED' : grant.state === filter;
}

/** Lists the signed-in user's agent grants: searchable by agent name, filterable by state and project policy, paged. */
export class ListOwnAgentGrantsUseCase {
  /**
   * @param dependencies - The stores the list reads.
   */
  constructor(private readonly dependencies: OwnAgentGrantsDependencies) {}

  /**
   * Lists one page.
   *
   * @param input - The user, search, filters and page.
   * @returns The page with the matching total.
   * @throws {Error} Only on a storage failure.
   */
  async execute(input: ListOwnAgentGrantsInput): Promise<OwnAgentGrantPage> {
    const { grants, clients, policies, settings, usage, clock } = this.dependencies;
    const needle = input.query.trim().toLowerCase();
    const today = utcDay(clock.now());
    const defaults = await settings.defaults();
    const matching: OwnAgentGrant[] = [];
    const counts = { connected: 0, revoked: 0 };
    for (const grant of await grants.listForUser(input.userId)) {
      const client = await clients.findById(grant.agentClientId);
      const agentName = client?.name ?? '';
      if (needle !== '' && !agentName.toLowerCase().includes(needle)) continue;
      const projectIds = grant.liveProjectIds();
      if (input.policy !== null) {
        let found = false;
        for (const projectId of projectIds) {
          const policy = (await policies.findByProject(projectId)) ?? ProjectAgentPolicy.defaultFor(projectId, defaults);
          if (policy.mode === input.policy) {
            found = true;
            break;
          }
        }
        if (!found) continue;
      }
      counts[grant.state === 'REVOKED' ? 'revoked' : 'connected'] += 1;
      if (!hasState(grant, input.state)) continue;
      matching.push({ grant, agentName, projectCount: projectIds.length, editsToday: await usage.usedOn(grant.id, today) });
    }
    const paged = keyedPage(
      matching,
      [{ of: (item) => item.grant.createdAt.getTime(), descending: true }],
      (item) => item.grant.id.value,
      input.after,
      pageSize(input.limit),
    );
    return { items: paged.items, total: matching.length, next: paged.next, counts };
  }
}

/** Which of a grant's projects to list: every one, those it still covers, or those that left it. */
export type OwnGrantProjectCoverage = 'all' | 'covered' | 'removed';

/** Lists one of the user's grants' projects: searchable by name, filterable by coverage and paged. */
export class ListOwnGrantProjectsUseCase {
  /**
   * @param dependencies - The stores the list reads.
   */
  constructor(private readonly dependencies: OwnAgentGrantsDependencies) {}

  /**
   * Lists one page of the grant's projects, the ones still covered first.
   *
   * @param input - The user, the grant, the search and the page.
   * @param input.userId - The signed-in user.
   * @param input.grantId - The grant whose projects are listed.
   * @param input.query - Part of a project name; empty for all.
   * @param input.coverage - Every project, only those still covered, or only those that left the grant.
   * @param input.after - The previous page's `next` cursor, or null for the first page.
   * @param input.limit - Page size.
   * @returns The page, or not found for a grant that is not the user's.
   * @throws {Error} Only on a storage failure.
   */
  async execute(input: {
    readonly userId: UserId;
    readonly grantId: AgentGrantId;
    readonly query: string;
    readonly coverage: OwnGrantProjectCoverage;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<Result<{ items: OwnGrantProject[]; total: number; next: string | null }, AgentGrantNotFoundError>> {
    const found = await ownGrant(this.dependencies.grants, input.userId, input.grantId);
    if (!found.success) return found;
    const needle = input.query.trim().toLowerCase();
    const projects: OwnGrantProject[] = [];
    for (const row of found.value.projects) {
      if (input.coverage === 'covered' && row.removedAt !== null) continue;
      if (input.coverage === 'removed' && row.removedAt === null) continue;
      const project = await this.dependencies.projects.findById(row.projectId);
      const name = project?.name.value ?? '';
      if (needle !== '' && !name.toLowerCase().includes(needle)) continue;
      projects.push({ id: row.projectId, name, removedAt: row.removedAt });
    }
    const paged = keyedPage(
      projects,
      [{ of: (item) => Number(item.removedAt !== null) }, { of: (item) => item.name }],
      (item) => item.id.value,
      input.after,
      pageSize(input.limit),
    );
    return { success: true, value: { items: paged.items, total: projects.length, next: paged.next } };
  }
}

/** Pauses, resumes and revokes one of the signed-in user's grants. */
export class ChangeOwnAgentGrantUseCase {
  /**
   * @param dependencies - The stores and the grant-ending service.
   */
  constructor(private readonly dependencies: OwnAgentGrantsDependencies) {}

  /**
   * Pauses an active grant: the agent's streams close and its requests are refused until resumed.
   *
   * @param userId - The signed-in user.
   * @param grantId - The user's grant to change.
   * @param context - The request origin, for the audit.
   * @returns The paused grant, not found for another user's grant, or a state error when it is not active.
   * @throws {Error} Only on a storage failure.
   */
  async pause(
    userId: UserId,
    grantId: AgentGrantId,
    context?: RequestContext,
  ): Promise<Result<AgentGrant, AgentGrantNotFoundError | AgentStateTransitionError>> {
    const found = await ownGrant(this.dependencies.grants, userId, grantId);
    if (!found.success) return found;
    return this.dependencies.endAgentGrant.pause(grantId, 'USER', { actorId: userId, context });
  }

  /**
   * Resumes a grant the user paused.
   *
   * @param userId - The signed-in user.
   * @param grantId - The user's grant to change.
   * @param context - The request origin, for the audit.
   * @returns The active grant, not found for another user's grant, or a state error when it is not paused.
   * @throws {Error} Only on a storage failure.
   */
  async resume(
    userId: UserId,
    grantId: AgentGrantId,
    context?: RequestContext,
  ): Promise<Result<AgentGrant, AgentGrantNotFoundError | AgentStateTransitionError>> {
    const found = await ownGrant(this.dependencies.grants, userId, grantId);
    if (!found.success) return found;
    const now = this.dependencies.clock.now();
    const changed = await changeAgentGrant(this.dependencies.grants, grantId, (stored) => stored.resume(now));
    if (!changed.success) return changed;
    const resumed = changed.value;
    announceAgentsChanged(this.dependencies.events, [resumed]);
    await recordAuditSuccess(
      this.dependencies.auditLogs,
      {
        actorId: userId,
        projectId: null,
        action: AUDIT_AGENT_GRANT_RESUMED,
        resourceType: 'AgentGrant',
        resourceId: grantId.value,
        metadata: { agentClientId: resumed.agentClientId.value },
        context,
      },
      this.dependencies.logger,
    );
    return { success: true, value: resumed };
  }

  /**
   * Revokes a grant: its tokens stop working on the next request and its streams close.
   *
   * @param userId - The signed-in user.
   * @param grantId - The user's grant to change.
   * @param context - The request origin, for the audit.
   * @returns The revoked grant, or not found for another user's grant.
   * @throws {Error} Only on a storage failure.
   */
  async revoke(userId: UserId, grantId: AgentGrantId, context?: RequestContext): Promise<Result<AgentGrant, AgentGrantNotFoundError>> {
    const found = await ownGrant(this.dependencies.grants, userId, grantId);
    if (!found.success) return found;
    return this.dependencies.endAgentGrant.revoke(grantId, 'USER', { actorId: userId, context });
  }

  /**
   * Revokes every grant the user holds, but only when the list they were shown is the current one: the
   * same live grants, none changed since. The comparison and the revocation are one atomic step of the
   * grant store, so a change landing between them cannot slip through; otherwise nothing is revoked.
   *
   * @param userId - The signed-in user.
   * @param shown - Every live grant as the user was shown it.
   * @param context - The request origin, for the audit.
   * @returns The revoked grants, or a refusal when the shown list is not the current one.
   * @throws {Error} Only on a storage failure.
   */
  async revokeAll(
    userId: UserId,
    shown: readonly ShownGrant[],
    context?: RequestContext,
  ): Promise<Result<AgentGrant[], AgentGrantsChangedError>> {
    const listed: Array<{ id: AgentGrantId; updatedAt: Date }> = [];
    for (const item of shown) {
      // An id that is not a grant id cannot name one of the user's grants: the list is not current.
      if (!UUID_V4.test(item.id)) return { success: false, error: new AgentGrantsChangedError() };
      listed.push({ id: AgentGrantId.create(item.id), updatedAt: item.updatedAt });
    }
    const revoked = await this.dependencies.endAgentGrant.revokeListed(userId, listed, 'REVOKE_ALL', { actorId: userId, context });
    if (revoked === null) return { success: false, error: new AgentGrantsChangedError() };
    return { success: true, value: revoked };
  }
}
