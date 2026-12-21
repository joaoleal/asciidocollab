import type { ActiveAgent, AgentFileActivityStore } from '../../ports/live/agent-file-activity-store';
import type { Clock } from '../../ports/time/clock';
import type { ProjectId } from '../../value-objects/ids/project-id';

/** What listing a project's active agents reads. */
export interface ListActiveAgentsDependencies {
  /** Agent file activity. */
  readonly activity: Pick<AgentFileActivityStore, 'activeAgents'>;
  /** The current time, which decides who is still inside the activity window. */
  readonly clock: Clock;
}

/**
 * Lists the agents that made a request in a project within the activity window, as the collaboration
 * server knows them. It says nothing about names or rights: the API joins those from its own records.
 */
export class ListActiveAgentsUseCase {
  /**
   * @param deps - The activity store and the clock.
   */
  constructor(private readonly deps: ListActiveAgentsDependencies) {}

  /**
   * Lists the project's active agents.
   *
   * @param projectId - The project asked about; the API has checked who may ask.
   * @returns One entry per grant, most recently active first.
   * @throws {Error} Only on a storage failure.
   */
  async execute(projectId: ProjectId): Promise<readonly ActiveAgent[]> {
    return this.deps.activity.activeAgents(projectId, this.deps.clock.now());
  }
}
