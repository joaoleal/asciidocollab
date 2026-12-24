import { ProjectId } from '@asciidocollab/domain';
import type { MemberProjectAgentsSummary, UserId } from '@asciidocollab/domain';
import type { ProjectAgentsChangeDto } from '@asciidocollab/shared';
import type { FastifyBaseLogger } from 'fastify';
import type { FileTreeEventBus } from '../plugins/file-tree-event-bus';
import { projectAgentsSummaryDto } from './project-agents-summary';

/** One person's open stream. */
interface Listener {
  /** Who listens. */
  readonly userId: UserId;
  /**
   * Delivers a change of one of the person's projects.
   *
   * @param change - The project and what its card shows now.
   */
  readonly send: (change: ProjectAgentsChangeDto) => void;
}

/** What the feed reads and reports to. */
export interface ProjectAgentsFeedDependencies {
  /** Every project's events. */
  readonly bus: Pick<FileTreeEventBus, 'subscribeAll'>;
  /**
   * Reads a changed project once for everyone listening.
   *
   * @param projectId - The project that changed.
   * @param listenerIds - Everyone who listens, members or not.
   */
  readonly summarize: (projectId: ProjectId, listenerIds: readonly UserId[]) => Promise<MemberProjectAgentsSummary | null>;
  /** Where a failed read is noted. */
  readonly log: Pick<FastifyBaseLogger, 'warn'>;
}

/**
 * The one listener behind every project list stream of this process. A change to a project's agents is
 * read once, whoever listens, and sent to the listeners who are members at that moment; without
 * listeners nothing is read. It holds a person to a number of open streams, since each costs a
 * connection for as long as it lasts.
 */
export class ProjectAgentsFeed {
  private readonly listeners = new Set<Listener>();
  /** The projects being read, each with whether it changed again meanwhile. */
  private readonly reading = new Map<string, boolean>();
  private leaveBus: (() => void) | null = null;

  /**
   * @param dependencies - The bus, the read shared by all listeners and the logger.
   * @param perUserCap - The most streams one person may hold open at once.
   */
  constructor(
    private readonly dependencies: ProjectAgentsFeedDependencies,
    private readonly perUserCap: number,
  ) {}

  /**
   * Tells whether a person may open one more stream.
   *
   * @param userId - The person asking.
   * @returns False while they hold as many as allowed.
   */
  hasRoom(userId: UserId): boolean {
    let open = 0;
    for (const listener of this.listeners) if (listener.userId.equals(userId)) open += 1;
    return open < this.perUserCap;
  }

  /**
   * Starts delivering changes to one stream.
   *
   * @param userId - Who listens.
   * @param send - Receives each change of a project they are in.
   * @returns Stops the delivery.
   */
  listen(userId: UserId, send: Listener['send']): () => void {
    const listener: Listener = { userId, send };
    this.listeners.add(listener);
    this.leaveBus ??= this.dependencies.bus.subscribeAll((projectId, event) => {
      if (event.type === 'agents-changed' || event.type === 'agent-policy-changed') void this.tell(projectId);
    });
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size > 0) return;
      this.leaveBus?.();
      this.leaveBus = null;
    };
  }

  /**
   * Reads a changed project and sends it to its listening members. A change that comes while the project
   * is being read costs one more read, however many come, and a project's changes stay in order.
   *
   * @param projectId - The project that changed.
   */
  private async tell(projectId: string): Promise<void> {
    if (this.reading.has(projectId)) {
      this.reading.set(projectId, true);
      return;
    }
    do {
      this.reading.set(projectId, false);
      try {
        await this.deliver(projectId);
      } catch (error) {
        this.dependencies.log.warn({ err: error, projectId }, "a change to a project's agents could not be read");
      }
    } while (this.reading.get(projectId) === true);
    this.reading.delete(projectId);
  }

  private async deliver(projectId: string): Promise<void> {
    const people = new Map([...this.listeners].map((listener) => [listener.userId.value, listener.userId]));
    if (people.size === 0) return;
    const read = await this.dependencies.summarize(ProjectId.create(projectId), [...people.values()]);
    if (read === null) return;
    const members = new Set(read.memberIds.map((id) => id.value));
    const change = { projectId, agents: projectAgentsSummaryDto(read.summary) };
    for (const listener of this.listeners) if (members.has(listener.userId.value)) listener.send(change);
  }
}
