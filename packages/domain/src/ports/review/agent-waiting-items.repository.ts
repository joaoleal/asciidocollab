import type { PendingAction } from '../../entities/agent/pending-action';
import type { ReviewComment } from '../../entities/review-comment';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { UserId } from '../../value-objects/ids/user-id';

/** The two kinds of things an agent leaves for a person to decide. */
export type AgentWaitingItemKind = 'suggestion' | 'pending-action';

/** Something an agent proposed, in the version somebody saw. */
export interface AgentWaitingItemVersion {
  /** What it is. */
  readonly kind: AgentWaitingItemKind;
  /** The id of the suggestion or pending action. */
  readonly id: string;
  /** Its last change when it was seen. */
  readonly updatedAt: Date;
}

/** Something an agent proposed that waits for a decision. */
export interface AgentWaitingItem extends AgentWaitingItemVersion {
  /** The project it would change. */
  readonly projectId: ProjectId;
}

/** Whose items, and where. */
export interface AgentWaitingScope {
  /** The agent's grant. */
  readonly grantId: AgentGrantId;
  /** Only items in these projects. */
  readonly projectIds: readonly ProjectId[];
  /** Now; an action whose expiry is at or before this no longer waits. */
  readonly at: Date;
}

/** What one decision declined. */
export interface DeclinedAgentItems {
  /** The suggestions, deleted with their threads. */
  readonly suggestions: readonly ReviewComment[];
  /** The actions, now `REJECTED`. */
  readonly actions: readonly PendingAction[];
}

/**
 * Everything one agent has waiting for a decision, across its suggestions and pending actions, read and
 * declined as a whole. A suggestion somebody is accepting right now does not wait and is never touched.
 */
export interface AgentWaitingItemsRepository {
  /**
   * Lists what waits: suggestions, open and outdated, and undecided actions that did not expire.
   *
   * @param scope - Whose, and where.
   * @returns All of them, each with its version.
   * @throws {Error} Only on a storage failure.
   */
  list(scope: AgentWaitingScope): Promise<AgentWaitingItem[]>;

  /**
   * Declines everything that waits, but only when the caller's list is exactly that: the same items, in
   * the same versions. The comparison and the change are one atomic step, so nothing that arrives,
   * changes or is decided meanwhile is declined unseen, and never only a part of the list.
   *
   * @param scope - Whose, and where.
   * @param listed - Every item as the person saw it.
   * @param by - Who declines.
   * @returns What was declined, or null when the list was not the current one and nothing changed.
   * @throws {Error} Only on a storage failure.
   */
  declineListed(scope: AgentWaitingScope, listed: readonly AgentWaitingItemVersion[], by: UserId): Promise<DeclinedAgentItems | null>;
}
