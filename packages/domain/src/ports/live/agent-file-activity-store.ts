import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { LiveDocumentKey } from '../storage/collaborative-document-service';

/** One agent request in a project, as the API reports it. */
export interface AgentFileTouch {
  /** The project the request is about. */
  readonly projectId: ProjectId;
  /** The grant the agent acts under. */
  readonly grantId: AgentGrantId;
  /** The file the request names, or null when it is about the project as a whole. */
  readonly fileNodeId: FileNodeId | null;
  /** The file's live document, or null for a binary file and for a request that names no file. */
  readonly document: LiveDocumentKey | null;
}

/** An agent working in a project recently. */
export interface ActiveAgent {
  /** Its grant. */
  readonly grantId: AgentGrantId;
  /** The files it used, most recent first; empty when its requests named none. */
  readonly fileNodeIds: readonly FileNodeId[];
  /** Its last request in the project. */
  readonly lastActivityAt: Date;
}

/**
 * When agents last used which files: it keeps a document's revision journal while an agent works on it,
 * and says which agents are active now. Entries older than the activity window no longer count and are
 * swept with `expireBefore`. Every method is asynchronous, so a shared store has the same shape.
 */
export interface AgentFileActivityStore {
  /**
   * Records an agent request about a file, or about the project as a whole.
   *
   * @param touch - The project, grant, file and its document.
   * @param now - When the request came.
   * @returns Once the request is recorded.
   * @throws {Error} Only on a storage failure.
   */
  touch(touch: AgentFileTouch, now: Date): Promise<void>;

  /**
   * Reads the last agent request about a document.
   *
   * @param document - The live document.
   * @returns When an agent last used it, or null when none did (or it was swept).
   * @throws {Error} Only on a storage failure.
   */
  lastActivityAt(document: LiveDocumentKey): Promise<Date | null>;

  /**
   * Tells whether an agent used a document within the activity window.
   *
   * @param document - The live document.
   * @param now - The current time.
   * @returns True when an agent request about it came within the window.
   * @throws {Error} Only on a storage failure.
   */
  isInUse(document: LiveDocumentKey, now: Date): Promise<boolean>;

  /**
   * Lists the agents with a request in a project within the activity window.
   *
   * @param projectId - Project whose recently active agents are listed.
   * @param now - The current time.
   * @returns One entry per grant, most recently active first.
   * @throws {Error} Only on a storage failure.
   */
  activeAgents(projectId: ProjectId, now: Date): Promise<readonly ActiveAgent[]>;

  /**
   * Forgets every request older than a time.
   *
   * @param cutoff - Requests before this instant are dropped.
   * @returns How many entries were dropped.
   * @throws {Error} Only on a storage failure.
   */
  expireBefore(cutoff: Date): Promise<number>;
}
