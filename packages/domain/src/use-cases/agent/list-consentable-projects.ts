import { ProjectAgentPolicy } from '../../entities/agent/project-agent-policy';
import type { AgentOAuthError } from '../../errors/agent/agent-oauth-error';
import type { AgentRefusedError } from '../../errors/agent/agent-refused';
import type { ProjectAgentPolicyRepository } from '../../ports/agent/project-agent-policy.repository';
import type { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import type { ProjectRepository } from '../../ports/project/project.repository';
import type { InstanceAgentSettings } from '../../services/instance-agent-settings';
import type { Result } from '../../types/result';
import type { AgentClientId } from '../../value-objects/ids/agent-client-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { UserId } from '../../value-objects/ids/user-id';
import type { DecideConsentUseCase } from './decide-consent';
import { keyedPage } from './keyed-page';
import { AGENT_PAGE_MAX } from './list-granted-projects';

/** Why a project cannot be chosen on the consent page. */
export type ConsentUnavailableReason = 'project_policy' | 'client_not_allowed';

/** One project on the consent page's picker. */
export interface ConsentableProject {
  /** The project. */
  readonly id: ProjectId;
  /** Its name. */
  readonly name: string;
  /** The user's role in it. */
  readonly role: string;
  /** The owner's agent policy mode. */
  readonly policyMode: string;
  /** Null when the project can be chosen; otherwise why not. */
  readonly unavailable: ConsentUnavailableReason | null;
}

/** One page of the picker. */
export interface ConsentableProjectPage {
  /** The projects on this page, by name. */
  readonly items: readonly ConsentableProject[];
  /** How many projects match the search and filter, across all pages, so "select all" can say how many. */
  readonly total: number;
  /** The cursor the next page starts after, or null on the last page. */
  readonly next: string | null;
}

/** Which part of the picker is shown. */
export interface ProjectPickerView {
  /** Case-insensitive part of a project name; empty for all. */
  readonly query: string;
  /** `allowing` shows only projects that can be chosen (the default view); `all` shows the others too. */
  readonly policy: 'allowing' | 'all';
  /** The previous page's `next` cursor, or null for the first page. */
  readonly after: string | null;
  /** Page size, capped at the listing maximum. */
  readonly limit: number;
}

/** What the consent page's picker asks for. */
export interface ListConsentableProjectsInput extends ProjectPickerView {
  /** The consent request the page shows. */
  readonly requestId: string;
  /** The signed-in user. */
  readonly userId: UserId;
}

/** The stores a list of projects an agent may be given is read from. */
export interface ProjectPickerDependencies {
  /** The user's memberships. */
  readonly members: Pick<ProjectMemberRepository, 'findByUserId'>;
  /** Project names. */
  readonly projects: Pick<ProjectRepository, 'findById'>;
  /** Owners' agent policies. */
  readonly policies: Pick<ProjectAgentPolicyRepository, 'findByProject'>;
  /** The default policy for a project without one. */
  readonly settings: Pick<InstanceAgentSettings, 'defaults'>;
}

/** Whose projects are offered to which agent. */
export interface ProjectPickerSubject {
  /** The signed-in user. */
  readonly userId: UserId;
  /** The agent's client. */
  readonly agentClientId: AgentClientId;
  /** The only projects to offer; empty for all of the user's. */
  readonly within: readonly ProjectId[];
}

/**
 * Tells why a project's owner does not let an agent work there.
 *
 * @param policy - The project's agent policy.
 * @param agentClientId - The agent's client.
 * @returns The reason, or null when the project can be chosen.
 */
export function unavailableTo(policy: ProjectAgentPolicy, agentClientId: AgentClientId): ConsentUnavailableReason | null {
  if (policy.mode === 'DISABLED') return 'project_policy';
  return policy.allowsClient(agentClientId) ? null : 'client_not_allowed';
}

/**
 * Lists one page of the user's projects by name, each with the user's role, the owner's policy and whether
 * the agent may work there.
 *
 * @param dependencies - The stores the page is read from.
 * @param subject - Whose projects, and for which agent.
 * @param view - The search, the filter and the page.
 * @returns The page with the matching total.
 * @throws {Error} Only on a storage failure.
 */
export async function projectPickerPage(
  dependencies: ProjectPickerDependencies,
  subject: ProjectPickerSubject,
  view: ProjectPickerView,
): Promise<ConsentableProjectPage> {
  const defaults = await dependencies.settings.defaults();
  const needle = view.query.trim().toLowerCase();
  const candidates: ConsentableProject[] = [];
  for (const { projectId, role } of await dependencies.members.findByUserId(subject.userId)) {
    if (subject.within.length > 0 && !subject.within.some((id) => id.equals(projectId))) continue;
    const project = await dependencies.projects.findById(projectId);
    if (project === null || project.archivedAt !== null) continue;
    const name = project.name.value;
    if (needle !== '' && !name.toLowerCase().includes(needle)) continue;
    const policy = (await dependencies.policies.findByProject(projectId)) ?? ProjectAgentPolicy.defaultFor(projectId, defaults);
    const unavailable = unavailableTo(policy, subject.agentClientId);
    if (view.policy === 'allowing' && unavailable !== null) continue;
    candidates.push({ id: projectId, name, role: role.value, policyMode: policy.mode, unavailable });
  }
  const limit = Math.max(1, Math.min(view.limit, AGENT_PAGE_MAX));
  const { items, next } = keyedPage(candidates, [{ of: (item) => item.name }], (item) => item.id.value, view.after, limit);
  return { items, total: candidates.length, next };
}

/** The consent request reader and the stores the consent page's picker reads. */
export interface ListConsentableProjectsDependencies extends ProjectPickerDependencies {
  /** Reads the consent request, validated as the decision will. */
  readonly consent: Pick<DecideConsentUseCase, 'describe'>;
}

/**
 * Lists the projects the consent page may offer: the user's projects (only those the request named, when
 * it named any), each with the user's role and the owner's policy, and marked unavailable when the policy
 * turns agents off or does not allow this agent. By default only projects that can be chosen are shown.
 */
export class ListConsentableProjectsUseCase {
  /**
   * @param dependencies - The consent request reader and the stores the picker reads.
   */
  constructor(private readonly dependencies: ListConsentableProjectsDependencies) {}

  /**
   * Lists one page of the picker.
   *
   * @param input - The request, the user, the search, the filter and the page.
   * @returns The page with the matching total, or why the consent request cannot be decided.
   * @throws {Error} Only on a storage failure.
   */
  async execute(input: ListConsentableProjectsInput): Promise<Result<ConsentableProjectPage, AgentOAuthError | AgentRefusedError>> {
    const described = await this.dependencies.consent.describe(input.requestId, input.userId);
    if (!described.success) return described;
    const { client, projectIds } = described.value;
    const subject = { userId: input.userId, agentClientId: client.id, within: projectIds };
    return { success: true, value: await projectPickerPage(this.dependencies, subject, input) };
  }
}
