import type { AgentChangeMarkerRepository } from '../../ports/agent/agent-change-marker.repository';
import type { Clock } from '../../ports/time/clock';

/** Milliseconds in a day. */
const DAY_MS = 86_400_000;

/** What a sweep of the marks touches. */
export interface SweepAgentChangeMarkersDependencies {
  /** The marks. */
  readonly markers: Pick<AgentChangeMarkerRepository, 'expireBefore'>;
  /** For how many days a mark is kept. */
  readonly days: number;
  /** The time of the sweep. */
  readonly clock: Clock;
}

/** Deletes the marks on text agents changed longer ago than marks are kept; the audit record says who did it after that. */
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
    const { markers, days, clock } = this.deps;
    return markers.expireBefore(new Date(clock.now().getTime() - days * DAY_MS));
  }
}
