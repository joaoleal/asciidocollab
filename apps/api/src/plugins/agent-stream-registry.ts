import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';
import { streamMatches } from '@asciidocollab/domain';
import type { AgentGrantId, AgentStreamEntry, AgentStreamSelector, ProjectId, StreamRegistry } from '@asciidocollab/domain';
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
   * @param onProjectChanged - Told the project of every stream added or removed, after the change, so
   *   the people watching it re-read its active agents; omitted where nobody listens.
   */
  constructor(private readonly onProjectChanged?: (projectId: ProjectId) => void) {}

  /**
   * Tells the listener a project's streams changed; a failing listener is logged and never fails the change.
   *
   * @param projectId - Where a stream opened or closed.
   */
  private changed(projectId: ProjectId): void {
    try {
      this.onProjectChanged?.(projectId);
    } catch (error) {
      logger.warn({ err: error, projectId: projectId.value }, 'announcing a change to the agent streams failed');
    }
  }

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
    this.changed(entry.projectId);
    return true;
  }

  /**
   * @param id - The stream that ended on its own.
   */
  unregister(id: string): void {
    const entry = this.entries.get(id);
    if (entry === undefined) return;
    this.entries.delete(id);
    this.changed(entry.projectId);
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
      this.changed(entry.projectId);
    }
    return matched.length;
  }

  /**
   * @param projectId - The project asked about.
   * @returns Each grant with an open stream on it once, in the order its first stream opened.
   */
  grantsStreaming(projectId: ProjectId): AgentGrantId[] {
    const grants: AgentGrantId[] = [];
    for (const entry of this.entries.values()) {
      if (entry.projectId.equals(projectId) && !grants.some((grantId) => grantId.equals(entry.grantId))) grants.push(entry.grantId);
    }
    return grants;
  }
}

/**
 * Decorates `app.agentStreams` with this process's registry. When the project event publisher is
 * registered first, every stream opened or ended tells the project's browsers its active agents changed.
 */
export const agentStreamRegistryPlugin = fp(
  async function (app: FastifyInstance) {
    const publish = app.hasDecorator('projectEvents')
      ? (projectId: ProjectId) => app.projectEvents.publish(projectId, { type: 'agents-changed' })
      : undefined;
    app.decorate('agentStreams', new InMemoryAgentStreamRegistry(publish));
  },
  { name: 'agent-stream-registry' },
);
