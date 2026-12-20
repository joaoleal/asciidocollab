import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';
import { streamMatches } from '@asciidocollab/domain';
import type { AgentStreamEntry, AgentStreamSelector, StreamRegistry } from '@asciidocollab/domain';
import type { AgentRefusalReason } from '@asciidocollab/primitives';
import pino from 'pino';

declare module 'fastify' {
  interface FastifyInstance {
    agentStreams: StreamRegistry;
  }
}

const logger = pino({ name: 'agent-stream-registry' });

/**
 * The open agent event streams of this API process. Node runs one callback at a time, and
 * `tryRegister` counts and adds without yielding, so the per-grant cap holds however many requests
 * race. Streams on other API processes are not here: each stream re-checks its grant periodically.
 */
export class InMemoryAgentStreamRegistry implements StreamRegistry {
  private readonly entries = new Map<string, AgentStreamEntry>();

  /**
   * @param entry - The stream to add.
   * @param cap - The most streams one grant may hold open.
   * @returns True when added; false when the grant is at its cap.
   */
  tryRegister(entry: AgentStreamEntry, cap: number): boolean {
    let open = 0;
    for (const other of this.entries.values()) {
      if (other.grantId.equals(entry.grantId)) open += 1;
    }
    if (open >= cap) return false;
    this.entries.set(entry.id, entry);
    return true;
  }

  /**
   * @param id - The stream that ended on its own.
   */
  unregister(id: string): void {
    this.entries.delete(id);
  }

  /**
   * Removes each matching stream first, then closes it, so a stream whose close throws is still gone
   * and the others are still closed.
   *
   * @param selector - Which streams.
   * @param reason - What each agent is told.
   * @returns How many streams were closed.
   */
  close(selector: AgentStreamSelector, reason: AgentRefusalReason): number {
    const matched = [...this.entries.values()].filter((entry) => streamMatches(entry, selector));
    for (const entry of matched) {
      this.entries.delete(entry.id);
      try {
        entry.close(reason);
      } catch (error) {
        logger.warn({ err: error, streamId: entry.id }, 'closing an agent stream failed');
      }
    }
    return matched.length;
  }
}

/** Decorates `app.agentStreams` with this process's registry. */
export const agentStreamRegistryPlugin = fp(
  async function (app: FastifyInstance) {
    app.decorate('agentStreams', new InMemoryAgentStreamRegistry());
  },
  { name: 'agent-stream-registry' },
);
