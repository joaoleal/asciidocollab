import type { AgentRefusalReason } from '@asciidocollab/primitives';
import type { AgentEditSession } from '../entities/agent/agent-edit-session';
import type { AgentEditSessionRepository } from '../ports/agent/agent-edit-session.repository';
import type { AgentStreamSelector, StreamRegistry } from '../ports/events/stream-registry';
import type { Logger } from '../ports/observability/logger';
import type { CollaborativeDocumentService } from '../ports/storage/collaborative-document-service';
import type { Clock } from '../ports/time/clock';

/** How long the live side gets to take an agent out of the editor before the rest goes on. */
const REMOVAL_DEADLINE_MS = 2000;

/** How many agents are taken out of the editor at the same time. */
const REMOVALS_AT_ONCE = 10;

/** What agents have open. */
export interface StopAgentWorkDependencies {
  /** Open event streams of this server. */
  readonly streams: Pick<StreamRegistry, 'close'>;
  /** The files agents work on. */
  readonly sessions: Pick<AgentEditSessionRepository, 'closeAll'>;
  /** Shows agents at work and holds their claims. */
  readonly collaboration: Pick<CollaborativeDocumentService, 'updateAgentPresence'>;
  /** When the work ends. */
  readonly clock: Clock;
  /** Sink for an agent that could not be taken out of the editor. */
  readonly logger?: Logger;
}

/**
 * Ends what agents have open once their access ended: their event streams on this server, and their edit
 * sessions with the claims and the presence people see. Access has already ended by then, so a failure is
 * logged and nothing more; an agent left in the editor leaves it ten minutes after its last request.
 */
export class StopAgentWork {
  /**
   * @param dependencies - The streams, the sessions and the live side.
   */
  constructor(private readonly dependencies: StopAgentWorkDependencies) {}

  /**
   * Ends the work a change of access is about.
   *
   * @param selector - Whose work, and where.
   * @param reason - What a listening agent is told.
   * @returns Once people no longer see the agents, or the live side did not answer.
   */
  async stop(selector: AgentStreamSelector, reason: AgentRefusalReason): Promise<void> {
    const { streams, sessions, clock, logger } = this.dependencies;
    streams.close(selector, reason);
    let ended: AgentEditSession[];
    try {
      ended = await sessions.closeAll(selector, clock.now());
    } catch (error) {
      logger?.warn("could not close agents' edit sessions", { error, selector: selector.kind });
      return;
    }
    for (let next = 0; next < ended.length; next += REMOVALS_AT_ONCE) {
      const removed = await Promise.all(ended.slice(next, next + REMOVALS_AT_ONCE).map((session) => this.remove(session)));
      // Once the live side does not answer, asking again for each of the others only holds up the caller.
      if (removed.includes(false)) {
        logger?.warn('could not take agents out of the editor', { selector: selector.kind });
        return;
      }
    }
  }

  /** Takes one agent out of the editor. */
  private async remove({ id, projectId }: AgentEditSession): Promise<boolean> {
    const { collaboration, clock } = this.dependencies;
    const deadline = new Date(clock.now().getTime() + REMOVAL_DEADLINE_MS);
    const removed = await collaboration.updateAgentPresence({ projectId, sessionId: id.value, touch: null, upsert: null, remove: true, deadline });
    return removed.success;
  }
}
