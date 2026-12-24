import type { User } from '../../entities/user';
import type { PermissionDeniedError } from '../../errors/common/permission-denied';
import type { AgentGrantRepository } from '../../ports/agent/agent-grant.repository';
import type { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import type { Result } from '../../types/result';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { requireProjectMember } from './review-authorization';
import { reviewNames, type AgentNames, type ReviewNamesDependencies } from './review-names';

/** Most people, and most agents, offered at once; a longer list is narrowed by typing. */
export const MENTION_CANDIDATES_MAX = 20;

/** The stores the offer is made from. */
export interface ListMentionCandidatesDependencies extends ReviewNamesDependencies {
  /** Who is in the project. */
  readonly members: ProjectMemberRepository;
  /** Which agents are connected to it. */
  readonly grants: Pick<AgentGrantRepository, 'findById' | 'listLiveForProject'>;
}

/** An agent a comment can name. */
export interface MentionableAgent extends AgentNames {
  /** Its grant. */
  readonly grantId: AgentGrantId;
}

/** Whom a comment in the project can name. */
export interface MentionCandidates {
  /** Members, by name. */
  readonly members: readonly User[];
  /** Connected agents, by name. */
  readonly agents: readonly MentionableAgent[];
}

/** Whom a person looks for. */
export interface ListMentionCandidatesInput {
  /** The signed-in member. */
  readonly actorId: UserId;
  /** The project. */
  readonly projectId: ProjectId;
  /** Part of a name, in any case; empty for everyone. */
  readonly query: string;
}

/** Offers the members and connected agents a comment or a task can be addressed to. */
export class ListMentionCandidatesUseCase {
  /**
   * @param dependencies - The stores the offer is made from.
   */
  constructor(private readonly dependencies: ListMentionCandidatesDependencies) {}

  /**
   * Lists who matches.
   *
   * @param input - The member, the project and the text typed so far.
   * @returns The first matches of each kind, or a refusal for someone outside the project.
   * @throws {Error} Only on a storage failure.
   */
  async execute({ actorId, projectId, query }: ListMentionCandidatesInput): Promise<Result<MentionCandidates, PermissionDeniedError>> {
    const { members, users, grants } = this.dependencies;
    const denied = await requireProjectMember(members, projectId, actorId);
    if (denied) return { success: false, error: denied };
    const needle = query.trim().toLowerCase();
    const matches = (name: string): boolean => name.toLowerCase().includes(needle);

    const people: User[] = [];
    for (const member of await members.findByProjectId(projectId)) {
      const user = await users.findById(member.userId);
      if (user !== null && matches(user.displayName)) people.push(user);
    }
    const names = reviewNames(this.dependencies);
    const agents: MentionableAgent[] = [];
    for (const grant of await grants.listLiveForProject(projectId)) {
      const named = await names.agent(grant.id);
      if (matches(named.agentName) || matches(named.userName)) agents.push({ grantId: grant.id, ...named });
    }
    return {
      success: true,
      value: {
        members: people.toSorted((a, b) => a.displayName.localeCompare(b.displayName)).slice(0, MENTION_CANDIDATES_MAX),
        agents: agents
          .toSorted((a, b) => a.agentName.localeCompare(b.agentName) || a.userName.localeCompare(b.userName))
          .slice(0, MENTION_CANDIDATES_MAX),
      },
    };
  }
}
