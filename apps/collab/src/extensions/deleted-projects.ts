import type { connectedPayload, Document, Extension, Hocuspocus } from '@hocuspocus/server';
import { ProjectId, type FileNodeRepository } from '@asciidocollab/domain';
import { COLLAB_PROJECT_DELETED, presenceRoomName } from '@asciidocollab/shared';
import type { AwarenessAgentPresencePublisher } from '../agent-presence.js';

/** How a session ends whose project was deleted; the browser shows the reason and stays away. */
const PROJECT_DELETED = { code: 1008, reason: COLLAB_PROJECT_DELETED };

/** Ends the sessions of a project that no longer exists. */
export interface ProjectRooms {
  /**
   * Disconnects everyone from the rooms of a deleted project.
   *
   * @param projectId - Whose rooms to empty.
   * @returns How many connections were ended.
   */
  closeProject(projectId: string): Promise<number>;
}

/**
 * Closes the document rooms and the presence room of a project the API has deleted. Nothing is saved:
 * the write-back of a closing room finds its document gone and leaves nothing behind (see
 * `PersistenceExtension`).
 *
 * A connection still being set up belongs to no room yet, so the project is remembered and the
 * connection ended once it is made. An id can come back, as the demo project's does when it is rebuilt, so
 * the records are asked each time, and a project that has some again is forgotten here.
 */
export class DeletedProjectsExtension implements Extension, ProjectRooms {
  private readonly deleted = new Set<string>();

  /**
   * @param hocuspocus - Gives the server that owns the rooms; asked when needed, as the server is built after this.
   * @param agents - The agents shown in the rooms.
   * @param fileNodeRepo - Tells whether a project is there: each one has at least its root folder.
   */
  constructor(
    private readonly hocuspocus: () => Pick<Hocuspocus, 'documents'>,
    private readonly agents: Pick<AwarenessAgentPresencePublisher, 'entries' | 'clear'>,
    private readonly fileNodeRepo: Pick<FileNodeRepository, 'findByProjectId'>,
  ) {}

  /**
   * Disconnects everyone from the rooms of a deleted project, and takes its agents out of sight.
   *
   * @param projectId - Whose rooms to empty.
   * @returns How many connections were ended.
   * @throws {Error} Never.
   */
  async closeProject(projectId: string): Promise<number> {
    this.deleted.add(projectId);
    for (const { sessionId, projectId: at } of await this.agents.entries()) {
      if (at.value === projectId) await this.agents.clear(sessionId);
    }
    const connections = [...this.hocuspocus().documents.values()]
      .filter((room) => isRoomOf(room, projectId))
      .flatMap((room) => room.getConnections());
    for (const connection of connections) connection.close(PROJECT_DELETED);
    return connections.length;
  }

  /**
   * Ends a connection that was still being set up when its project was deleted.
   *
   * @param payload - The connection and the room it joined.
   * @returns Once it is ended, or left alone.
   * @throws {Error} Never.
   */
  async connected({ documentName, connection }: Pick<connectedPayload, 'documentName' | 'connection'>): Promise<void> {
    const projectId = [...this.deleted].find((deleted) => isRoomOf({ name: documentName }, deleted));
    if (projectId === undefined) return;
    if (await this.isBack(projectId)) this.deleted.delete(projectId);
    else connection.close(PROJECT_DELETED);
  }

  /** Without an answer it counts as deleted, the last thing known about it. */
  private async isBack(projectId: string): Promise<boolean> {
    try {
      const nodes = await this.fileNodeRepo.findByProjectId(ProjectId.create(projectId));
      return nodes.length > 0;
    } catch {
      return false;
    }
  }
}

function isRoomOf({ name }: Pick<Document, 'name'>, projectId: string): boolean {
  return name === presenceRoomName(projectId) || name.startsWith(`${projectId}/`);
}
