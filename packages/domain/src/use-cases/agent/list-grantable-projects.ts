import { AgentGrantNotFoundError } from '../../errors/agent/agent-grant-not-found';
import type { AgentGrantRepository } from '../../ports/agent/agent-grant.repository';
import type { Clock } from '../../ports/time/clock';
import type { Result } from '../../types/result';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { latestGrantExpiry } from './change-agent-access';
import { projectPickerPage } from './list-consentable-projects';
import type { ConsentableProjectPage, ProjectPickerDependencies, ProjectPickerView } from './list-consentable-projects';

/** The stores read to tell what a connected agent may still be given. */
export interface ListGrantableProjectsDependencies extends ProjectPickerDependencies {
  /** The grants. */
  readonly grants: Pick<AgentGrantRepository, 'findById'>;
  /** Now, from which the longest allowed lifetime counts. */
  readonly clock: Clock;
}

/** Which agent, and which part of the picker. */
export interface ListGrantableProjectsInput extends ProjectPickerView {
  /** The signed-in user. */
  readonly userId: UserId;
  /** The user's grant. */
  readonly grantId: AgentGrantId;
}

/** What a connected agent may be given. */
export interface GrantableProjectPage extends ConsentableProjectPage {
  /** The latest end the user may choose now. */
  readonly latestExpiry: Date;
}

/** Lists what the user may give an agent that is connected already: their projects, and until when. */
export class ListGrantableProjectsUseCase {
  /**
   * @param dependencies - The stores the picker reads.
   */
  constructor(private readonly dependencies: ListGrantableProjectsDependencies) {}

  /**
   * Lists one page. Projects the agent works in already are among them.
   *
   * @param input - The user, the grant, the search, the filter and the page.
   * @returns The page, or not found for another user's grant.
   * @throws {Error} Only on a storage failure.
   */
  async execute(input: ListGrantableProjectsInput): Promise<Result<GrantableProjectPage, AgentGrantNotFoundError>> {
    const { grants, settings, clock } = this.dependencies;
    const { userId } = input;
    const grant = await grants.findById(input.grantId);
    if (grant === null || !grant.userId.equals(userId)) return { success: false, error: new AgentGrantNotFoundError() };
    const page = await projectPickerPage(this.dependencies, { userId, agentClientId: grant.agentClientId, within: [] }, input);
    return { success: true, value: { ...page, latestExpiry: latestGrantExpiry(await settings.defaults(), clock.now()) } };
  }
}
