import type { AgentCapability } from '@asciidocollab/primitives';
import type { ProjectAgentPolicy } from '../../entities/agent/project-agent-policy';
import { AgentRefusedError } from '../../errors/agent/agent-refused';
import type { Result } from '../../types/result';
import { AgentRefusal } from '../../value-objects/agent/agent-refusal';
import type { ProjectId } from '../../value-objects/ids/project-id';
import {
  auditRead,
  authorizeRead,
  notFound,
  settleRead,
  type AgentReadDependencies,
  type AgentReadRequest,
  type AllowedRead,
} from './agent-read-support';

/** Most items one page of an agent listing holds. */
export const AGENT_PAGE_MAX = 200;

/** A project as an agent sees it: what it is called and what the agent may do there now. */
export interface GrantedProject {
  /** The project. */
  readonly id: ProjectId;
  /** The project's name. */
  readonly name: string;
  /** The user's current role in it. */
  readonly role: string;
  /** The owner's agent policy. */
  readonly policy: ProjectAgentPolicy;
  /** What the agent may do there now. */
  readonly effective: readonly AgentCapability[];
}

/** One page of granted projects, ordered by id. */
export interface GrantedProjectPage {
  /** The projects on this page. */
  readonly items: readonly GrantedProject[];
  /** The id after which the next page starts, or null on the last page. */
  readonly next: string | null;
}

/** A page request: where to start and how many. */
export interface AgentPageRequest {
  /** The last id of the previous page, or null for the first page. */
  readonly after: string | null;
  /** Page size, capped at the listing maximum. */
  readonly limit: number;
}

/**
 * Builds the agent's view of one project from an allowed decision.
 *
 * @param dependencies - Projects and the authorizer.
 * @param projectId - The project shown.
 * @param allowed - The decision that let the agent see it.
 * @returns The view, or null when the project no longer exists.
 */
async function viewOf(
  dependencies: Pick<AgentReadDependencies, 'projects' | 'authorizer'>,
  projectId: ProjectId,
  allowed: AllowedRead,
): Promise<GrantedProject | null> {
  const project = await dependencies.projects.findById(projectId);
  if (project === null) return null;
  return {
    id: projectId,
    name: project.name.value,
    role: allowed.role,
    policy: allowed.policy,
    effective: await dependencies.authorizer.effectiveCapabilities(allowed, projectId),
  };
}

/**
 * Lists the projects the agent can see now: the grant's projects where the user is still a member and
 * the policy, client and scopes let the agent read. A project that refuses is left out, not reported.
 */
export class ListGrantedProjectsUseCase {
  /**
   * @param dependencies - The stores and services agent reads use.
   */
  constructor(private readonly dependencies: AgentReadDependencies) {}

  /**
   * Lists one page of visible projects.
   *
   * @param request - The grant and request origin.
   * @param page - Where the page starts and its size.
   * @returns The page, or a `grant_state` refusal when the grant cannot be used.
   * @throws {Error} Only on a storage failure.
   */
  async execute(request: AgentReadRequest, page: AgentPageRequest): Promise<Result<GrantedProjectPage, AgentRefusedError>> {
    const grant = await this.dependencies.grants.findById(request.principal.grantId);
    if (grant === null || !grant.isUsableAt(this.dependencies.clock.now())) {
      return { success: false, error: new AgentRefusedError(AgentRefusal.create('grant_state')) };
    }
    const limit = Math.max(1, Math.min(page.limit, AGENT_PAGE_MAX));
    const candidates = grant
      .liveProjectIds()
      .filter((id) => page.after === null || id.value > page.after)
      .toSorted((a, b) => (a.value < b.value ? -1 : 1));
    const items: GrantedProject[] = [];
    let next: string | null = null;
    for (const projectId of candidates) {
      if (items.length === limit) {
        next = items.at(-1)?.id.value ?? null;
        break;
      }
      const allowed = await authorizeRead(this.dependencies, request, projectId, 'projects:read', []);
      if (!allowed.success) continue;
      const view = await viewOf(this.dependencies, projectId, allowed.value);
      if (view !== null) items.push(view);
    }
    await auditRead(this.dependencies, request, grant, null, 'projects', { count: items.length });
    return { success: true, value: { items, next } };
  }
}

/** Shows one granted project, answered as not found when it is missing or outside the grant. */
export class GetGrantedProjectUseCase {
  /**
   * @param dependencies - The stores and services agent reads use.
   */
  constructor(private readonly dependencies: AgentReadDependencies) {}

  /**
   * Shows the project with the agent's current role, policy and capabilities there.
   *
   * @param request - The grant and request origin.
   * @param projectId - The project asked for.
   * @returns The project, or the refusal (not found for a missing or out-of-grant project).
   * @throws {Error} Only on a storage failure.
   */
  async execute(request: AgentReadRequest, projectId: ProjectId): Promise<Result<GrantedProject, AgentRefusedError>> {
    const allowed = await authorizeRead(this.dependencies, request, projectId, 'projects:read', []);
    if (!allowed.success) return allowed;
    const view = await viewOf(this.dependencies, projectId, allowed.value);
    if (view === null) return notFound();
    await settleRead(this.dependencies, request, allowed.value.grant, { projectId, file: null, operation: 'project' });
    return { success: true, value: view };
  }
}
