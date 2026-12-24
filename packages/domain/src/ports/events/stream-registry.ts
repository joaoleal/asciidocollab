import type { AgentRefusalReason } from '@asciidocollab/primitives';
import { AgentClientId } from '../../value-objects/ids/agent-client-id';
import { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import { UserId } from '../../value-objects/ids/user-id';

/** A stored token an open stream depends on: revoking it ends the stream. */
export interface AgentStreamCredential {
  /** The token's row id. */
  readonly tokenId: string;
  /** When it expires; a token forgotten after this merely expired, and was not revoked. */
  readonly expiresAt: Date;
}

/** One open agent event stream, indexed every way a revocation can name it. */
export interface AgentStreamEntry {
  /** Unique id of this stream. */
  readonly id: string;
  /** The grant the stream's credential carries. */
  readonly grantId: AgentGrantId;
  /** The grant's user. */
  readonly userId: UserId;
  /** The project the stream watches. */
  readonly projectId: ProjectId;
  /** The grant's client. */
  readonly agentClientId: AgentClientId;
  /** The token the stream was opened with and, for one exchanged from another, that one too. */
  readonly credentials: readonly AgentStreamCredential[];
  /**
   * Tells the agent why its access ended and ends the response. Called at most once, by the registry.
   *
   * @param reason - What the agent is told.
   */
  close(reason: AgentRefusalReason): void;
}

/** Names the streams opened with one access token, or with a token exchanged from it. */
export interface AgentTokenStreamSelector {
  /** Selects by token. */
  readonly kind: 'token';
  /** The revoked access token's id. */
  readonly tokenId: string;
}

/** Which open streams a revocation closes. */
export type AgentStreamSelector =
  | { readonly kind: 'grant'; readonly grantId: AgentGrantId }
  | { readonly kind: 'user'; readonly userId: UserId }
  | { readonly kind: 'project'; readonly projectId: ProjectId }
  | { readonly kind: 'member'; readonly userId: UserId; readonly projectId: ProjectId }
  | { readonly kind: 'grantInProject'; readonly grantId: AgentGrantId; readonly projectId: ProjectId }
  | { readonly kind: 'client'; readonly agentClientId: AgentClientId }
  | AgentTokenStreamSelector
  | { readonly kind: 'all' };

/**
 * Which agents' work an end of access is about: every selector but a token, which names streams alone
 * (an edit session belongs to a grant, not to the token it was opened with).
 */
export type AgentWorkSelector = Exclude<AgentStreamSelector, AgentTokenStreamSelector>;

/**
 * The one registry of open agent event streams. Every trigger that ends or narrows an agent's access
 * calls `close`, so a stream on the same server ends at once; a stream on another server is caught by
 * its periodic re-check.
 */
export interface StreamRegistry {
  /**
   * Adds a stream unless its grant already holds `cap` open streams, as one atomic step: of streams
   * racing for the last place, exactly one gets it.
   *
   * @param entry - The stream to add.
   * @param cap - The most streams one grant may hold open.
   * @returns True when added; false when the grant is at its cap.
   */
  tryRegister(entry: AgentStreamEntry, cap: number): boolean;

  /**
   * Removes a stream that ended on its own (the agent disconnected or the stream reached its age);
   * nothing is sent to it.
   *
   * @param id - The stream's id; an unknown id is ignored.
   */
  unregister(id: string): void;

  /**
   * Ends every matching stream with a reason and removes it.
   *
   * @param selector - Which streams.
   * @param reason - What each agent is told.
   * @returns How many streams were closed.
   */
  close(selector: AgentStreamSelector, reason: AgentRefusalReason): number;

  /**
   * Names the grants holding an open stream on a project: an agent listening there counts as active
   * now even while it sends no request.
   *
   * @param projectId - The project asked about.
   * @returns Each such grant once, in the order its first stream opened.
   */
  grantsStreaming(projectId: ProjectId): AgentGrantId[];
}

/**
 * Tells whether an open stream falls under a selector.
 *
 * @param entry - The open stream.
 * @param selector - The revocation's selector.
 * @returns True when the selector names the stream.
 */
export function streamMatches(entry: AgentStreamEntry, selector: AgentStreamSelector): boolean {
  switch (selector.kind) {
    case 'grant': {
      return entry.grantId.equals(selector.grantId);
    }
    case 'user': {
      return entry.userId.equals(selector.userId);
    }
    case 'project': {
      return entry.projectId.equals(selector.projectId);
    }
    case 'member': {
      return entry.userId.equals(selector.userId) && entry.projectId.equals(selector.projectId);
    }
    case 'grantInProject': {
      return entry.grantId.equals(selector.grantId) && entry.projectId.equals(selector.projectId);
    }
    case 'client': {
      return entry.agentClientId.equals(selector.agentClientId);
    }
    case 'token': {
      return entry.credentials.some((credential) => credential.tokenId === selector.tokenId);
    }
    case 'all': {
      return true;
    }
  }
}
