import type { ProjectId } from '../../value-objects/ids/project-id';
import type { YjsStateId } from '../../value-objects/ids/yjs-state-id';
import type { AgentSessionPresence, FollowingRange } from '../storage/collaborative-document-service';

/** A place in one of an entry's documents that follows its text. */
export interface PublishedPlace {
  /** The document. */
  readonly yjsStateId: YjsStateId;
  /** The place. */
  readonly anchor: FollowingRange;
}

/** A claimed region as people see it. */
export interface PublishedClaim extends PublishedPlace {
  /** The claim's id. */
  readonly id: string;
}

/** What people see of one agent's edit session. */
export interface AgentPresenceEntry extends AgentSessionPresence {
  /** The edit session. */
  readonly sessionId: string;
  /** The project it is in. */
  readonly projectId: ProjectId;
  /** Its live claims. */
  readonly claims: readonly PublishedClaim[];
  /** Where it changed text last, or null before its first change. */
  readonly cursor: PublishedPlace | null;
  /** The agent's last request. */
  readonly lastRequestAt: Date;
}

/**
 * Shows agents to the people in a project and in the documents they work on. It shows what it is told
 * until it is told otherwise: how long an entry stands is decided by its caller. Every method is
 * asynchronous, so a shared publisher has the same shape.
 */
export interface AgentPresencePublisher {
  /**
   * Shows an entry, in place of the session's earlier one.
   *
   * @param entry - What to show.
   * @returns Once it is on its way to everyone connected; whoever connects later sees it too.
   * @throws {Error} Only on a failure of the channel.
   */
  publish(entry: AgentPresenceEntry): Promise<void>;

  /**
   * Takes a session's entry away; nothing happens when there is none.
   *
   * @param sessionId - Whose entry goes.
   * @returns Once it is gone.
   * @throws {Error} Only on a failure of the channel.
   */
  clear(sessionId: string): Promise<void>;

  /**
   * Lists what is shown now.
   *
   * @returns Every entry, in every project, in the order they first appeared.
   * @throws {Error} Only on a failure of the channel.
   */
  entries(): Promise<readonly AgentPresenceEntry[]>;
}
