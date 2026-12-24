import type { AgentActivity } from '@asciidocollab/primitives';
import type { AgentEditSession } from '../../entities/agent/agent-edit-session';
import type { AgentEditSessionId } from '../../value-objects/ids/agent-edit-session-id';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { AgentWorkSelector } from '../events/stream-registry';

/**
 * The files agents work on now. A session that expired counts as closed for every method. Each change is
 * one atomic step of the store that touches only its own field, so requests an agent makes side by side
 * never undo each other.
 */
export interface AgentEditSessionRepository {
  /**
   * Stores a new session unless its grant has too many open. Counting and storing are one step, so of
   * sessions opened at once no more get through than the limit allows.
   *
   * @param session - A new session.
   * @param openLimit - How many open sessions the grant may have.
   * @returns False when the limit stood in the way and nothing was stored.
   * @throws {Error} Only on a storage failure.
   */
  create(session: AgentEditSession, openLimit: number): Promise<boolean>;

  /**
   * Finds an open session of a grant.
   *
   * @param grantId - The grant asking; a session of another one is not found.
   * @param id - The session.
   * @param now - The current time.
   * @returns The session, or null when the grant has no such open one.
   * @throws {Error} Only on a storage failure.
   */
  findOpen(grantId: AgentGrantId, id: AgentEditSessionId, now: Date): Promise<AgentEditSession | null>;

  /**
   * Lists the open sessions in a project.
   *
   * @param projectId - Where the agents work.
   * @param now - The current time.
   * @returns The sessions of every grant, the newest first.
   * @throws {Error} Only on a storage failure.
   */
  listOpen(projectId: ProjectId, now: Date): Promise<AgentEditSession[]>;

  /**
   * Starts the lifetime of every open session of a grant again; one that is already due later stays so.
   *
   * @param grantId - The grant that made a request.
   * @param now - When it did.
   * @returns Its open sessions, the oldest first.
   * @throws {Error} Only on a storage failure.
   */
  renewOpen(grantId: AgentGrantId, now: Date): Promise<AgentEditSession[]>;

  /**
   * Notes what an agent does in its session.
   *
   * @param grantId - The grant asking.
   * @param id - The session.
   * @param activity - What it does from now on.
   * @param now - The current time.
   * @returns The session as it is then, or null when the grant has no such open one.
   * @throws {Error} Only on a storage failure.
   */
  changeActivity(grantId: AgentGrantId, id: AgentEditSessionId, activity: AgentActivity, now: Date): Promise<AgentEditSession | null>;

  /**
   * Notes that an agent saw a version of a file, in every open session of its grant that names the file.
   * A version older than the one noted changes nothing.
   *
   * @param grantId - The grant that read.
   * @param fileNodeId - What it read.
   * @param version - The version it now has.
   * @param now - The current time.
   * @returns Once noted.
   * @throws {Error} Only on a storage failure.
   */
  markSeen(grantId: AgentGrantId, fileNodeId: FileNodeId, version: number, now: Date): Promise<void>;

  /**
   * Closes an open session of a grant.
   *
   * @param grantId - The grant asking.
   * @param id - The session.
   * @param now - The current time.
   * @returns The session this call closed, or null when the grant has no such open one.
   * @throws {Error} Only on a storage failure.
   */
  close(grantId: AgentGrantId, id: AgentEditSessionId, now: Date): Promise<AgentEditSession | null>;

  /**
   * Closes every open session an end of access is about, named as the open event streams are.
   *
   * @param selector - Whose sessions, and where.
   * @param now - The current time.
   * @returns The sessions this call closed.
   * @throws {Error} Only on a storage failure.
   */
  closeAll(selector: AgentWorkSelector, now: Date): Promise<AgentEditSession[]>;

  /**
   * Deletes the sessions that are closed or expired; the audit log keeps what happened in them.
   *
   * @param now - The current time.
   * @returns How many went.
   * @throws {Error} Only on a storage failure.
   */
  deleteEnded(now: Date): Promise<number>;
}
