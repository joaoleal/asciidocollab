import {
  AUDIT_AGENT_EDIT_SESSION_CHANGED,
  AUDIT_AGENT_EDIT_SESSION_CLOSED,
  AUDIT_AGENT_EDIT_SESSION_OPENED,
  AUDIT_AGENT_READ,
  AUDIT_AGENT_TOKEN_ISSUED,
  AUDIT_AGENT_TOKEN_REFRESHED,
} from '../../audit-actions';
import type { AuditLog } from '../../entities/audit-log';
import type { AgentGrant } from '../../entities/agent/agent-grant';
import { AgentGrantNotFoundError } from '../../errors/agent/agent-grant-not-found';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { AgentGrantRepository } from '../../ports/agent/agent-grant.repository';
import type { StreamRegistry } from '../../ports/events/stream-registry';
import type { PendingActionRepository } from '../../ports/agent/pending-action.repository';
import type { DocumentRepository } from '../../ports/file-tree/document.repository';
import type { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import type { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import type { ProjectRepository } from '../../ports/project/project.repository';
import type { AgentWaitingItemsRepository } from '../../ports/review/agent-waiting-items.repository';
import type { Clock } from '../../ports/time/clock';
import type { Result } from '../../types/result';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import { DocumentId } from '../../value-objects/ids/document-id';
import { PendingActionId } from '../../value-objects/ids/pending-action-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { AGENT_ACTIVITY_WINDOW_MS } from '../../value-objects/live/journal-retention';
import { reviewItemFile } from './agent-review-support';
import { agentPath } from './agent-read-support';
import type { ActiveProjectAgentRow, ListActiveProjectAgentsUseCase } from './list-active-project-agents';
import { AGENT_PAGE_MAX } from './list-granted-projects';

/** The most projects the current activity is read for. */
export const AGENT_NOW_PROJECTS_MAX = 10;

/** What an agent at work records all the time and that changes nothing, so it would bury the rest. */
const ROUTINE_ACTIONS: readonly string[] = [
  AUDIT_AGENT_READ,
  AUDIT_AGENT_TOKEN_ISSUED,
  AUDIT_AGENT_TOKEN_REFRESHED,
  AUDIT_AGENT_EDIT_SESSION_OPENED,
  AUDIT_AGENT_EDIT_SESSION_CHANGED,
  AUDIT_AGENT_EDIT_SESSION_CLOSED,
];

/** The stores an agent's activity is read from. */
export interface ListAgentActivityDependencies {
  /** The grants. */
  readonly grants: Pick<AgentGrantRepository, 'findById'>;
  /** Project names. */
  readonly projects: Pick<ProjectRepository, 'findById'>;
  /** Whether the user still belongs to a project, before anything in it is looked up. */
  readonly members: Pick<ProjectMemberRepository, 'findByCompositeKey'>;
  /** The documents that decided suggestions were in. */
  readonly documents: Pick<DocumentRepository, 'findById'>;
  /** The files of those documents. */
  readonly fileNodes: Pick<FileNodeRepository, 'findById'>;
  /** What the agent asked a person to decide. */
  readonly pendingActions: Pick<PendingActionRepository, 'findById'>;
  /** Everything recorded. */
  readonly auditLogs: Pick<AuditLogRepository, 'findWithFilters'>;
  /** Which projects the agent listens to. */
  readonly streams: Pick<StreamRegistry, 'grantsStreaming'>;
  /** What agents are doing in a project now, as its members see it. */
  readonly activeAgents: Pick<ListActiveProjectAgentsUseCase, 'execute'>;
  /** What the agent has waiting for a decision, for its use of the open-suggestion limit. */
  readonly waiting: Pick<AgentWaitingItemsRepository, 'list'>;
  /** Fixes the instant a listing is read as of. */
  readonly clock: Clock;
}

/** Where a listing goes on: later entries never shift a page that was started before them. */
export interface AgentActivityCursor {
  /** The page, from 1. */
  readonly page: number;
  /** When the first page was read; newer entries are left out. */
  readonly until: Date;
}

/** Whose activity to list, and which page. */
export interface ListAgentActivityInput {
  /** The signed-in user. */
  readonly userId: UserId;
  /** One of the user's grants. */
  readonly grantId: AgentGrantId;
  /** Leaves out reads, sign-ins and starting or stopping work. */
  readonly changesOnly: boolean;
  /** The next-page cursor of the previous page, or null for the first. */
  readonly after: AgentActivityCursor | null;
  /** Page size, capped at the listing maximum. */
  readonly limit: number;
}

/** Who a recorded action is by. */
export type AgentActivityActor = 'agent' | 'user' | 'system';

/** One recorded action of an agent, or of its user on it. */
export interface AgentActivityEntry {
  /** The record's id. */
  readonly id: string;
  /** What was done, as an audit action such as `agent.proposed`. */
  readonly action: string;
  /** When it was recorded. */
  readonly at: Date;
  /** Who acted: the agent, its user, or the system, such as pausing it at a limit. */
  readonly by: AgentActivityActor;
  /** Where, or null for an action outside any project. */
  readonly projectId: ProjectId | null;
  /** That project's name, or null when there is none or it was deleted. */
  readonly projectName: string | null;
  /** The kind of read, such as `search`, or null. */
  readonly operation: string | null;
  /** The file it was about, or null when there is none, or it is gone and was not recorded. */
  readonly path: string | null;
  /** What the agent asked a person to decide, in one line such as `Deletes a.adoc`, or null. */
  readonly request: string | null;
  /** Why it was refused, rejected or paused, or null. */
  readonly reason: string | null;
}

/** What the agent is doing now in one project. */
export interface AgentNow {
  /** The project. */
  readonly projectId: ProjectId;
  /** Its name. */
  readonly projectName: string;
  /** The agent's row as the project's members see it. */
  readonly agent: ActiveProjectAgentRow;
}

/** The project where the agent has the most suggestions waiting, the one closest to its limit. */
export interface AgentMostOpenSuggestions {
  /** The project's name. */
  readonly projectName: string;
  /** How many wait there. */
  readonly count: number;
}

/** One page of an agent's activity. */
export interface AgentActivityPage {
  /** The entries, newest first. */
  readonly items: readonly AgentActivityEntry[];
  /** How many entries there are across every page. */
  readonly total: number;
  /** Where the next page starts, or null on the last. */
  readonly next: AgentActivityCursor | null;
  /** What the agent is doing now; filled on the first page only. */
  readonly now: readonly AgentNow[];
  /** Where it has the most suggestions waiting, or null when none waits; read on the first page only. */
  readonly mostOpenSuggestions: AgentMostOpenSuggestions | null;
}

/** What an entry was about. */
interface Subject {
  /** The file, or null. */
  readonly path: string | null;
  /** The request a person decided, or null. */
  readonly request: string | null;
}

/**
 * Reads a text fact of an audit entry.
 *
 * @param entry - The recorded action whose metadata is read.
 * @param key - The metadata member.
 * @returns The text, or null when the entry carries none.
 */
function fact(entry: AuditLog, key: string): string | null {
  const value = entry.metadata[key];
  return typeof value === 'string' ? value : null;
}

/**
 * Tells who a recorded action is by.
 *
 * @param entry - An entry on the agent's grant, or naming it.
 * @returns The agent, its user, or the system.
 */
function actorOf(entry: AuditLog): AgentActivityActor {
  if (entry.action === AUDIT_AGENT_READ || fact(entry, 'via') !== null) return 'agent';
  return entry.userId === null ? 'system' : 'user';
}

/**
 * Lists what one of the user's agents did and what the user did with it, from the audit log, with what
 * the agent is doing now. What other people decided about its work is not listed.
 */
export class ListAgentActivityUseCase {
  /**
   * @param dependencies - The stores the activity is read from.
   */
  constructor(private readonly dependencies: ListAgentActivityDependencies) {}

  /**
   * Lists one page.
   *
   * @param input - The user, the grant and the page.
   * @returns The page, or not found for a grant that is not the user's.
   * @throws {Error} Only on a storage failure.
   */
  async execute(input: ListAgentActivityInput): Promise<Result<AgentActivityPage, AgentGrantNotFoundError>> {
    const { grants, auditLogs, clock } = this.dependencies;
    const grant = await grants.findById(input.grantId);
    if (grant === null || !grant.userId.equals(input.userId)) return { success: false, error: new AgentGrantNotFoundError() };
    const { page, until } = input.after ?? { page: 1, until: clock.now() };
    const limit = Math.max(1, Math.min(input.limit, AGENT_PAGE_MAX));
    const recorded = { userId: input.userId.value, includeSystem: true, agentGrantId: grant.id.value, toDate: until };
    const found = await auditLogs.findWithFilters(
      input.changesOnly ? { ...recorded, excludedActionTypes: ROUTINE_ACTIONS } : recorded,
      { page, limit },
    );
    const names = new Map<string, string | null>();
    const subjects = new Map<string, Subject>();
    const items: AgentActivityEntry[] = [];
    for (const entry of found.items) {
      const subject = await this.subjectOf(entry, input.userId, subjects);
      items.push({
        id: entry.id.value,
        action: entry.action,
        at: entry.timestamp,
        by: actorOf(entry),
        projectId: entry.projectId,
        projectName: entry.projectId === null ? null : await this.nameOf(entry.projectId, names),
        operation: fact(entry, 'operation'),
        path: subject.path,
        request: subject.request,
        reason: fact(entry, 'reason'),
      });
    }
    return {
      success: true,
      value: {
        items,
        total: found.total,
        next: page * limit < found.total ? { page: page + 1, until } : null,
        now: input.after === null ? await this.nowOf(grant, names) : [],
        mostOpenSuggestions: input.after === null ? await this.mostOpen(grant, names) : null,
      },
    };
  }

  /**
   * Finds what an entry was about. A decision records only the document or the request it was on, so those
   * are looked up, once per listing and only in a project the user still belongs to.
   *
   * @param entry - The recorded action.
   * @param userId - Whose listing it is.
   * @param known - What was found so far, by document or request.
   * @returns The file and the request, each null when there is none or it is gone.
   */
  private async subjectOf(entry: AuditLog, userId: UserId, known: Map<string, Subject>): Promise<Subject> {
    const { members, documents, fileNodes, pendingActions } = this.dependencies;
    const { projectId, resourceType, resourceId } = entry;
    const path = fact(entry, 'path');
    const documentId = fact(entry, 'documentId');
    const isRequest = resourceType === 'PendingAction';
    const key = isRequest ? resourceId : documentId;
    if (path !== null || projectId === null || key === null) return { path, request: null };
    const found = known.get(key);
    if (found !== undefined) return found;
    let subject: Subject = { path: null, request: null };
    if ((await members.findByCompositeKey(projectId, userId)) !== null) {
      if (isRequest) {
        const action = await pendingActions.findById(projectId, PendingActionId.create(key));
        subject = { path: null, request: action?.effects[0] ?? null };
      } else {
        const file = await reviewItemFile({ documents, fileNodes }, projectId, { documentId: DocumentId.create(key) });
        subject = { path: file === null ? null : agentPath(file), request: null };
      }
    }
    known.set(key, subject);
    return subject;
  }

  /**
   * Reads what the agent is doing now, in the projects it listens to or was active in a moment ago.
   *
   * @param grant - Whose live projects are looked at.
   * @param names - Project names already read.
   * @returns One entry per project it is active in and its user can see.
   */
  private async nowOf(grant: AgentGrant, names: Map<string, string | null>): Promise<AgentNow[]> {
    const now = this.dependencies.clock.now();
    // Read apart from the listing, which may leave out the reads that show an agent is at work.
    const recent = await this.dependencies.auditLogs.findWithFilters(
      { userId: grant.userId.value, agentGrantId: grant.id.value, fromDate: new Date(now.getTime() - AGENT_ACTIVITY_WINDOW_MS), toDate: now },
      { page: 1, limit: AGENT_PAGE_MAX },
    );
    const active = new Set<string>();
    for (const entry of recent.items) {
      if (entry.projectId !== null && actorOf(entry) === 'agent') active.add(entry.projectId.value);
    }
    const projectIds = grant
      .liveProjectIds()
      .filter(
        (projectId) =>
          active.has(projectId.value) || this.dependencies.streams.grantsStreaming(projectId).some((grantId) => grantId.equals(grant.id)),
      );
    const working: AgentNow[] = [];
    for (const projectId of projectIds.slice(0, AGENT_NOW_PROJECTS_MAX)) {
      const listed = await this.dependencies.activeAgents.execute({ actorId: grant.userId, projectId });
      const agent = listed.success ? listed.value.items.find((row) => row.grantId.equals(grant.id)) : undefined;
      if (agent !== undefined) working.push({ projectId, projectName: (await this.nameOf(projectId, names)) ?? '', agent });
    }
    return working;
  }

  /**
   * Finds the live project with the most suggestions of the agent waiting.
   *
   * @param grant - Whose suggestions are counted.
   * @param names - Project names already read.
   * @returns The project's name and count, or null when nothing waits.
   */
  private async mostOpen(grant: AgentGrant, names: Map<string, string | null>): Promise<AgentMostOpenSuggestions | null> {
    const { waiting, clock } = this.dependencies;
    const counts = new Map<string, number>();
    const items = await waiting.list({ grantId: grant.id, projectIds: grant.liveProjectIds(), at: clock.now() });
    for (const { kind, projectId } of items) {
      if (kind === 'suggestion') counts.set(projectId.value, (counts.get(projectId.value) ?? 0) + 1);
    }
    const [most] = [...counts].toSorted(([, a], [, b]) => b - a);
    return most === undefined ? null : { projectName: (await this.nameOf(ProjectId.create(most[0]), names)) ?? '', count: most[1] };
  }

  /**
   * Reads a project's name once per listing.
   *
   * @param projectId - Which project is named.
   * @param names - The names read so far.
   * @returns The name, or null for a deleted project.
   */
  private async nameOf(projectId: ProjectId, names: Map<string, string | null>): Promise<string | null> {
    const known = names.get(projectId.value);
    if (known !== undefined) return known;
    const project = await this.dependencies.projects.findById(projectId);
    const name = project?.name.value ?? null;
    names.set(projectId.value, name);
    return name;
  }
}
