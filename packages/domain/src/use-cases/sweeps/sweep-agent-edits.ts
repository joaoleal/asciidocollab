import type { AgentEditIntentRepository } from '../../ports/agent/agent-edit-intent.repository';
import type { Clock } from '../../ports/time/clock';
import { ACCEPT_SETTLE_GRACE_MS } from './sweep-suggestions';

/** What a sweep of the agents' direct edits touches. */
export interface SweepAgentEditsDependencies {
  /** The edits being made. */
  readonly intents: Pick<AgentEditIntentRepository, 'recordAbandoned'>;
  /** The time of the sweep. */
  readonly clock: Clock;
  /** How long the live side may take to answer an edit, in milliseconds. */
  readonly collabDeadlineMs: number;
}

/**
 * Records the direct edits left behind by a process that died while it made them. Whether such a change is
 * in the document cannot be told, so the record says it may be, and it is never made again.
 */
export class SweepAgentEditsUseCase {
  /**
   * @param deps - The edits being made and the clock.
   */
  constructor(private readonly deps: SweepAgentEditsDependencies) {}

  /**
   * Runs one sweep.
   *
   * @returns How many edits it recorded.
   * @throws {Error} Only on a storage failure.
   */
  async execute(): Promise<number> {
    const { intents, clock, collabDeadlineMs } = this.deps;
    return intents.recordAbandoned(new Date(clock.now().getTime() - collabDeadlineMs - ACCEPT_SETTLE_GRACE_MS));
  }
}
