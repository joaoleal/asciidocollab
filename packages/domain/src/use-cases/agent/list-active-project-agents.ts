import type { AgentActivity, ProjectAgentPolicyMode } from '@asciidocollab/primitives';
import type { AgentClient } from '../../entities/agent/agent-client';
import type { AgentEditSession } from '../../entities/agent/agent-edit-session';
import type { AgentGrant } from '../../entities/agent/agent-grant';
import { PermissionDeniedError } from '../../errors/common/permission-denied';
import { ProjectNotFoundError } from '../../errors/project/project-not-found';
import type { AgentChangeMarkerRepository, LastDirectChange } from '../../ports/agent/agent-change-marker.repository';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { AgentEditSessionRepository } from '../../ports/agent/agent-edit-session.repository';
import type { AgentGrantRepository } from '../../ports/agent/agent-grant.repository';
import type { PendingActionRepository } from '../../ports/agent/pending-action.repository';
import type { ProjectAgentPolicyRepository } from '../../ports/agent/project-agent-policy.repository';
import type { StreamRegistry } from '../../ports/events/stream-registry';
import type { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import type { ActiveAgent } from '../../ports/live/agent-file-activity-store';
import type { Logger } from '../../ports/observability/logger';
import type { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import type { ProjectRepository } from '../../ports/project/project.repository';
import type { ReviewCommentRepository } from '../../ports/review/review-comment.repository';
import type { CollaborativeDocumentService } from '../../ports/storage/collaborative-document-service';
import type { Clock } from '../../ports/time/clock';
import type { UserRepository } from '../../ports/user/user.repository';
import type { Result } from '../../types/result';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { AGENT_ACTIVITY_WINDOW_MS } from '../../value-objects/live/journal-retention';

/** The most files one active agent row names; the most recently used come first. */
export const ACTIVE_AGENT_FILES_MAX = 50;

/** The stores and services the active-agent list and the project summary read. */
export interface ListActiveProjectAgentsDependencies {
  /** Projects, to tell a missing one apart. */
  readonly projects: Pick<ProjectRepository, 'findById'>;
  /** Memberships: who may see the list and who is an owner. */
  readonly members: Pick<ProjectMemberRepository, 'findByCompositeKey'>;
  /** Grants, read afresh so a revoked or disconnected agent is never shown. */
  readonly grants: Pick<AgentGrantRepository, 'findById'>;
  /** Agent names, and whether the instance still allows the agent. */
  readonly clients: Pick<AgentClientRepository, 'findById'>;
  /** The names of the members agents act for. */
  readonly users: Pick<UserRepository, 'findById'>;
  /** Project agent policies, for the project summary. */
  readonly policies: Pick<ProjectAgentPolicyRepository, 'findByProject'>;
  /** Where collab says which agents made a request recently, and in which files. */
  readonly collaboration: Pick<CollaborativeDocumentService, 'activeAgents'>;
  /** Open agent event streams: an agent listening counts as active. */
  readonly streams: Pick<StreamRegistry, 'grantsStreaming'>;
  /** Undecided pending actions: their agents are waiting for approval. */
  readonly pendingActions: Pick<PendingActionRepository, 'listOpenKeys'>;
  /** Undecided suggestions: an agent that made one a moment ago is proposing. */
  readonly reviews: Pick<ReviewCommentRepository, 'listSuggestionKeys'>;
  /** Open edit sessions, in which agents say what they do. */
  readonly sessions: Pick<AgentEditSessionRepository, 'listOpen'>;
  /** Marks of direct changes: an agent that made one a moment ago is editing. */
  readonly markers: Pick<AgentChangeMarkerRepository, 'listLastChanges'>;
  /** Tells how long ago an agent changed or suggested something. */
  readonly clock: Clock;
  /** File paths, and the check that a file belongs to the project. */
  readonly fileNodes: Pick<FileNodeRepository, 'findById'>;
  /** Sink for a collab failure that leaves the list incomplete. */
  readonly logger?: Logger;
}

/** What a viewer may do with one active agent from the list. */
export type ActiveAgentAction = 'disconnect' | 'pause' | 'resume' | 'activity';

/** A file an active agent used. */
export interface ActiveAgentFile {
  /** The file. */
  readonly fileNodeId: FileNodeId;
  /** Its project path, without the leading slash. */
  readonly path: string;
}

/** One agent active in the project now, as every member sees it. */
export interface ActiveProjectAgentRow {
  /** The grant the agent acts under. */
  readonly grantId: AgentGrantId;
  /** The agent's registered name: untrusted plain text. */
  readonly agentName: string;
  /** The display name of the member it acts for. */
  readonly userName: string;
  /** Whether the viewer is that member. */
  readonly own: boolean;
  /** Whether the grant is active or paused by its user or its quota. */
  readonly state: 'ACTIVE' | 'PAUSED';
  /** What it is doing. */
  readonly activity: AgentActivity;
  /** The project files it used recently, most recent first, at most {@link ACTIVE_AGENT_FILES_MAX}. */
  readonly files: readonly ActiveAgentFile[];
  /** Its last request in the project, or null when it only holds a live stream. */
  readonly lastActivityAt: Date | null;
  /** When it stops counting as active without another request, or null while it holds a live stream. */
  readonly activeUntil: Date | null;
  /** What the viewer may do with it from the list. */
  readonly allowedActions: readonly ActiveAgentAction[];
}

/** The agents active in a project now. */
export interface ActiveProjectAgents {
  /** One row per agent: most recently active first, the agents only listening last. */
  readonly items: readonly ActiveProjectAgentRow[];
  /** False when collab could not answer, so only the agents holding a live stream are listed. */
  readonly complete: boolean;
}

/** Who asks for which project's active agents. */
export interface ListActiveProjectAgentsInput {
  /** The signed-in member. */
  readonly actorId: UserId;
  /** The project. */
  readonly projectId: ProjectId;
}

/** A recently active or listening grant, before names and rights are joined. */
interface Candidate {
  /** The grant id. */
  readonly grantId: AgentGrantId;
  /** What collab recorded, or null for an agent only listening. */
  readonly recorded: ActiveAgent | null;
  /** Whether it holds a live stream on the project. */
  readonly streaming: boolean;
}

/**
 * Merges what collab recorded with the grants listening on the project, one candidate per grant.
 *
 * @param recorded - The agents collab saw, most recent first.
 * @param streaming - The grants with an open stream.
 * @returns The candidates: the recorded ones in their order, then those only listening.
 */
function candidatesOf(recorded: readonly ActiveAgent[], streaming: readonly AgentGrantId[]): Candidate[] {
  const candidates: Candidate[] = recorded.map((agent) => ({
    grantId: agent.grantId,
    recorded: agent,
    streaming: streaming.some((grantId) => grantId.equals(agent.grantId)),
  }));
  for (const grantId of streaming) {
    if (!candidates.some((candidate) => candidate.grantId.equals(grantId))) {
      candidates.push({ grantId, recorded: null, streaming: true });
    }
  }
  return candidates;
}

/**
 * Reads the candidates: collab's recent requests and this server's open streams. A collab failure
 * leaves only the streams, and says so.
 *
 * @param dependencies - Collab, the stream registry and the logger.
 * @param projectId - Whose active agents are read.
 * @returns The candidates and whether collab answered.
 */
async function readCandidates(
  dependencies: Pick<ListActiveProjectAgentsDependencies, 'collaboration' | 'streams' | 'logger'>,
  projectId: ProjectId,
): Promise<{ candidates: Candidate[]; complete: boolean }> {
  const recorded = await dependencies.collaboration.activeAgents(projectId);
  if (!recorded.success) dependencies.logger?.warn('could not read the active agents from collab', { error: recorded.error.name });
  const agents = recorded.success ? recorded.value : [];
  return { candidates: candidatesOf(agents, dependencies.streams.grantsStreaming(projectId)), complete: recorded.success };
}

/** What the agents of a project say they do in their open sessions, and what they changed lately. */
interface RecentWork {
  /** The open edit sessions, newest first. */
  readonly sessions: readonly AgentEditSession[];
  /** When each agent last changed text directly, within the activity window. */
  readonly changes: readonly LastDirectChange[];
  /** The start of the activity window. */
  readonly since: Date;
}

/** An agent that may still act in the project. */
interface LiveAgent {
  /** Its grant. */
  readonly grant: AgentGrant;
  /** Its client, approved. */
  readonly client: AgentClient;
}

/**
 * Reads a candidate's grant and client when the agent may still act: the grant is live and connected to
 * the project, and the client is approved.
 *
 * @param dependencies - The grants and clients.
 * @param candidate - An agent seen active, by its grant.
 * @param projectId - Where it must still be connected.
 * @returns The agent, or null for a missing, revoked or disconnected grant, or a suspended or removed client.
 */
async function liveAgent(
  dependencies: Pick<ListActiveProjectAgentsDependencies, 'grants' | 'clients'>,
  candidate: Candidate,
  projectId: ProjectId,
): Promise<LiveAgent | null> {
  const grant = await dependencies.grants.findById(candidate.grantId);
  if (grant === null || grant.state === 'REVOKED' || !grant.coversProject(projectId)) return null;
  const client = await dependencies.clients.findById(grant.agentClientId);
  return client?.state === 'APPROVED' ? { grant, client } : null;
}

/**
 * Lists the agents active in a project now: those with a request in the last ten minutes, as collab
 * recorded it, and those holding a live event stream. Every member sees every agent, the member it
 * acts for, its activity and the project files it used; a revoked or disconnected grant, and an agent
 * whose client is suspended or removed, is never shown. Actions are decided here for the viewer: an owner may disconnect any agent; the agent's own
 * user may pause or resume it, disconnect it and open its activity.
 */
export class ListActiveProjectAgentsUseCase {
  /**
   * @param dependencies - The stores and services the list reads.
   */
  constructor(private readonly dependencies: ListActiveProjectAgentsDependencies) {}

  /**
   * Lists the active agents.
   *
   * @param input - The member and the project.
   * @returns The rows and whether the list is complete, not found for a missing project, or a refusal for
   *   a non-member.
   * @throws {Error} Only on a storage failure.
   */
  async execute(input: ListActiveProjectAgentsInput): Promise<Result<ActiveProjectAgents, ProjectNotFoundError | PermissionDeniedError>> {
    const { projects, members, pendingActions } = this.dependencies;
    const project = await projects.findById(input.projectId);
    if (project === null) return { success: false, error: new ProjectNotFoundError(input.projectId.value) };
    const member = await members.findByCompositeKey(input.projectId, input.actorId);
    if (member === null) {
      return {
        success: false,
        error: new PermissionDeniedError('Permission denied', 'ProjectAgents', input.projectId.value, 'not_a_member'),
      };
    }
    const owner = member.role.value === 'owner';
    const { candidates, complete } = await readCandidates(this.dependencies, input.projectId);
    const waiting = await pendingActions.listOpenKeys(input.projectId, { grantId: null, fileNodeId: null });
    const now = this.dependencies.clock.now();
    const since = new Date(now.getTime() - AGENT_ACTIVITY_WINDOW_MS);
    const [sessions, changes] = await Promise.all([
      this.dependencies.sessions.listOpen(input.projectId, now),
      this.dependencies.markers.listLastChanges(input.projectId, since),
    ]);
    const work: RecentWork = { sessions, changes, since };
    const items: ActiveProjectAgentRow[] = [];
    for (const candidate of candidates) {
      const agent = await liveAgent(this.dependencies, candidate, input.projectId);
      if (agent === null) continue;
      const { grant, client } = agent;
      const own = grant.userId.equals(input.actorId);
      const state = grant.state === 'PAUSED' ? 'PAUSED' : 'ACTIVE';
      const lastActivityAt = candidate.recorded?.lastActivityAt ?? null;
      const user = await this.dependencies.users.findById(grant.userId);
      items.push({
        grantId: grant.id,
        agentName: client.name,
        userName: user?.displayName ?? '',
        own,
        state,
        activity: waiting.some((action) => action.grantId.equals(grant.id))
          ? 'WAITING_APPROVAL'
          : await this.lastDid(input.projectId, grant.id, work),
        files: await this.filesOf(candidate, input.projectId),
        lastActivityAt,
        activeUntil: activeUntilOf(candidate),
        allowedActions: actionsFor(owner, own, state),
      });
    }
    return { success: true, value: { items, complete } };
  }

  /**
   * Tells what an agent does: what it says in its newest open session where it does more than read, else
   * the later of its last direct change and its last suggestion within the activity window, else reading.
   *
   * @param projectId - Where the agent works.
   * @param grantId - The agent.
   * @param work - The project's open sessions and recent direct changes.
   * @returns What the agent is shown to be doing.
   */
  private async lastDid(projectId: ProjectId, grantId: AgentGrantId, work: RecentWork): Promise<AgentActivity> {
    const said = work.sessions.find((session) => session.grantId.equals(grantId) && session.activity !== 'READING');
    if (said !== undefined) return said.activity;
    const editedAt = work.changes.find((change) => change.grantId.equals(grantId))?.appliedAt.getTime();
    const suggestions = await this.dependencies.reviews.listSuggestionKeys(projectId, { grantId });
    const proposedAt = suggestions.map(({ createdAt }) => createdAt.getTime()).filter((time) => time >= work.since.getTime());
    if (editedAt !== undefined && proposedAt.every((time) => time <= editedAt)) return 'EDITING';
    return proposedAt.length > 0 ? 'PROPOSING' : 'READING';
  }

  /**
   * Names the project files a candidate used, leaving out anything that is not a file of the project.
   *
   * @param candidate - The agent whose recent files are named.
   * @param projectId - Files outside it are left out.
   * @returns The files, most recent first.
   */
  private async filesOf(candidate: Candidate, projectId: ProjectId): Promise<ActiveAgentFile[]> {
    const files: ActiveAgentFile[] = [];
    for (const fileNodeId of candidate.recorded?.fileNodeIds ?? []) {
      if (files.length >= ACTIVE_AGENT_FILES_MAX) break;
      const node = await this.dependencies.fileNodes.findById(fileNodeId);
      if (node === null || node.type.value !== 'file' || !node.projectId.equals(projectId)) continue;
      files.push({ fileNodeId, path: node.path.value.replace(/^\/+/, '') });
    }
    return files;
  }
}

/**
 * Decides what the viewer may do with one agent.
 *
 * @param owner - Whether the viewer owns the project.
 * @param own - Whether the viewer is the agent's user.
 * @param state - The grant's state.
 * @returns The actions, in the order the list offers them.
 */
function actionsFor(owner: boolean, own: boolean, state: 'ACTIVE' | 'PAUSED'): ActiveAgentAction[] {
  if (own) return [state === 'ACTIVE' ? 'pause' : 'resume', 'disconnect', 'activity'];
  return owner ? ['disconnect'] : [];
}

/** A project's agent policy and its active agents, for its card. */
export interface ProjectAgentsSummary {
  /** The project's agent policy. */
  readonly policyMode: ProjectAgentPolicyMode;
  /**
   * One entry per live agent active now: when it stops counting as active without another request, or
   * null while it holds a live stream. Always empty while agents are off.
   */
  readonly activeUntil: readonly (Date | null)[];
}

/**
 * Says until when a candidate counts as active.
 *
 * @param candidate - An agent seen active.
 * @returns The end of its activity window, or null while it holds a live stream.
 */
function activeUntilOf(candidate: Candidate): Date | null {
  if (candidate.streaming || candidate.recorded === null) return null;
  return new Date(candidate.recorded.lastActivityAt.getTime() + AGENT_ACTIVITY_WINDOW_MS);
}

/**
 * Summarizes a project's agents for the project list: its policy, and until when each live agent
 * active now counts. A project with agents off has none, and collab is not asked. The caller has already
 * checked the viewer is a member.
 */
export class SummarizeProjectAgentsUseCase {
  /**
   * @param dependencies - The stores and services the summary reads.
   */
  constructor(private readonly dependencies: ListActiveProjectAgentsDependencies) {}

  /**
   * Summarizes one project.
   *
   * @param projectId - The project, which the caller may see.
   * @returns The policy and the active agents' ends; a collab failure leaves only the agents holding a live stream.
   * @throws {Error} Only on a storage failure.
   */
  async execute(projectId: ProjectId): Promise<ProjectAgentsSummary> {
    const policy = await this.dependencies.policies.findByProject(projectId);
    const policyMode = policy?.mode ?? 'DISABLED';
    if (policyMode === 'DISABLED') return { policyMode, activeUntil: [] };
    const { candidates } = await readCandidates(this.dependencies, projectId);
    const activeUntil: (Date | null)[] = [];
    for (const candidate of candidates) {
      if ((await liveAgent(this.dependencies, candidate, projectId)) !== null) activeUntil.push(activeUntilOf(candidate));
    }
    return { policyMode, activeUntil };
  }
}

/** A project's agent summary with the people it may be told to. */
export interface MemberProjectAgentsSummary {
  /** Those of the people asked about who are members of the project. */
  readonly memberIds: readonly UserId[];
  /** The summary, the same for each of them. */
  readonly summary: ProjectAgentsSummary;
}

/**
 * Summarizes a project's agents for many people at once, checking who is a member at that moment. The
 * listeners of a server ask it once for every change, whoever listens, so a person removed from a
 * project learns nothing more of it and one more listener costs no further read.
 */
export class SummarizeProjectAgentsForMembersUseCase {
  private readonly summarize: SummarizeProjectAgentsUseCase;

  /**
   * @param dependencies - The stores and services the summary reads.
   * @param members - The project's memberships, read once for everyone.
   */
  constructor(
    dependencies: ListActiveProjectAgentsDependencies,
    private readonly members: Pick<ProjectMemberRepository, 'findByProjectId'>,
  ) {
    this.summarize = new SummarizeProjectAgentsUseCase(dependencies);
  }

  /**
   * Summarizes one project for the people listening.
   *
   * @param projectId - The project that changed.
   * @param listenerIds - Everyone who listens, members or not.
   * @returns The members among them and the summary, or null when none of them is a member.
   * @throws {Error} Only on a storage failure.
   */
  async execute(projectId: ProjectId, listenerIds: readonly UserId[]): Promise<MemberProjectAgentsSummary | null> {
    const members = await this.members.findByProjectId(projectId);
    const inProject = new Set(members.map((member) => member.userId.value));
    const memberIds = listenerIds.filter((listenerId) => inProject.has(listenerId.value));
    return memberIds.length === 0 ? null : { memberIds, summary: await this.summarize.execute(projectId) };
  }
}
