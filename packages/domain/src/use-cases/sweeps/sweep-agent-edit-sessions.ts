import type { AgentEditSessionRepository } from '../../ports/agent/agent-edit-session.repository';
import type { Clock } from '../../ports/time/clock';

/** What a sweep of the edit sessions touches. */
export interface SweepAgentEditSessionsDependencies {
  /** The sessions. */
  readonly sessions: Pick<AgentEditSessionRepository, 'deleteEnded'>;
  /** The time of the sweep. */
  readonly clock: Clock;
}

/**
 * Deletes edit sessions that were closed or whose agent fell silent. An expired one already counts as closed
 * everywhere, and the live side stops showing it by itself.
 */
export class SweepAgentEditSessionsUseCase {
  /**
   * @param deps - The sessions and the clock.
   */
  constructor(private readonly deps: SweepAgentEditSessionsDependencies) {}

  /**
   * Runs one sweep.
   *
   * @returns How many sessions were deleted.
   * @throws {Error} Only on a storage failure.
   */
  async execute(): Promise<number> {
    const { sessions, clock } = this.deps;
    return sessions.deleteEnded(clock.now());
  }
}
