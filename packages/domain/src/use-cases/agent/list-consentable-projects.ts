import { ProjectAgentPolicy } from '../../entities/agent/project-agent-policy';
import type { AgentOAuthError } from '../../errors/agent/agent-oauth-error';
import type { AgentRefusedError } from '../../errors/agent/agent-refused';
import type { ProjectAgentPolicyRepository } from '../../ports/agent/project-agent-policy.repository';
import type { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import type { ProjectRepository } from '../../ports/project/project.repository';
import type { InstanceAgentSettings } from '../../services/instance-agent-settings';
import type { Result } from '../../types/result';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { UserId } from '../../value-objects/ids/user-id';
import type { DecideConsentUseCase } from './decide-consent';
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
  /** The id after which the next page starts, or null on the last page. */
  readonly next: string | null;
}

/** What the picker asks for. */
export interface ListConsentableProjectsInput {
  /** The consent request the page shows. */
  readonly requestId: string;
  /** The signed-in user. */
  readonly userId: UserId;
  /** Case-insensitive part of a project name; empty for all. */
  readonly query: string;
  /** `allowing` shows only projects that can be chosen (the default view); `all` shows the others too. */
  readonly policy: 'allowing' | 'all';
  /** The last id of the previous page, or null. */
  readonly after: string | null;
  /** Page size, capped at the listing maximum. */
  readonly limit: number;
}

/** The stores the picker reads. */
export interface ListConsentableProjectsDependencies {
  /** Reads the consent request, validated as the decision will. */
  readonly consent: Pick<DecideConsentUseCase, 'describe'>;
  /** The user's memberships. */
  readonly members: Pick<ProjectMemberRepository, 'findByUserId'>;
  /** Project names. */
  readonly projects: Pick<ProjectRepository, 'findById'>;
  /** Owners' agent policies. */
  readonly policies: Pick<ProjectAgentPolicyRepository, 'findByProject'>;
  /** The default policy for a project without one. */
  readonly settings: Pick<InstanceAgentSettings, 'defaults'>;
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
    const requested = described.value;
    const defaults = await this.dependencies.settings.defaults();
    const needle = input.query.trim().toLowerCase();
    const memberships = await this.dependencies.members.findByUserId(input.userId);
    const candidates: ConsentableProject[] = [];
    for (const member of memberships) {
      if (requested.projectIds.length > 0 && !requested.projectIds.some((id) => id.equals(member.projectId))) continue;
      const project = await this.dependencies.projects.findById(member.projectId);
      if (project === null || project.archivedAt !== null) continue;
      const name = project.name.value;
      if (needle !== '' && !name.toLowerCase().includes(needle)) continue;
      const policy =
        (await this.dependencies.policies.findByProject(member.projectId)) ?? ProjectAgentPolicy.defaultFor(member.projectId, defaults);
      let unavailable: ConsentUnavailableReason | null = null;
      if (policy.mode === 'DISABLED') unavailable = 'project_policy';
      else if (!policy.allowsClient(requested.client.id)) unavailable = 'client_not_allowed';
      if (input.policy === 'allowing' && unavailable !== null) continue;
      candidates.push({ id: member.projectId, name, role: member.role.value, policyMode: policy.mode, unavailable });
    }
    const sorted = candidates.toSorted((a, b) => a.name.localeCompare(b.name) || (a.id.value < b.id.value ? -1 : 1));
    const start = input.after === null ? 0 : sorted.findIndex((item) => item.id.value === input.after) + 1;
    const limit = Math.max(1, Math.min(input.limit, AGENT_PAGE_MAX));
    const items = sorted.slice(start, start + limit);
    const next = start + limit < sorted.length ? (items.at(-1)?.id.value ?? null) : null;
    return { success: true, value: { items, total: sorted.length, next } };
  }
}
