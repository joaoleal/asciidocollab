import { AGENT_CHANGE_MARKER_DAYS } from '../../entities/agent/agent-change-marker';
import type { AgentChangeMarkerRepository } from '../../ports/agent/agent-change-marker.repository';
import type { Clock } from '../../ports/time/clock';

/** Milliseconds in a day. */
const DAY_MS = 86_400_000;

/** What a sweep of the marks touches. */
export interface SweepAgentChangeMarkersDependencies {
  /** The marks. */
  readonly markers: Pick<AgentChangeMarkerRepository, 'expireBefore'>;
  /** The time of the sweep. */
  readonly clock: Clock;
}

/** Deletes the marks on text agents changed more than thirty days ago; the audit record says who did it after that. */
export class SweepAgentChangeMarkersUseCase {
  /**
   * @param deps - The marks and the clock.
   */
  constructor(private readonly deps: SweepAgentChangeMarkersDependencies) {}

  /**
   * Runs one sweep.
   *
   * @returns How many marks were deleted.
   * @throws {Error} Only on a storage failure.
   */
  async execute(): Promise<number> {
    const { markers, clock } = this.deps;
    return markers.expireBefore(new Date(clock.now().getTime() - AGENT_CHANGE_MARKER_DAYS * DAY_MS));
  }
}
