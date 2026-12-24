import type { AgentChangeMarker } from '../../entities/agent/agent-change-marker';
import type { PermissionDeniedError } from '../../errors/common/permission-denied';
import { FileNodeNotFoundError } from '../../errors/file-tree/file-node-not-found';
import type { ProjectNotFoundError } from '../../errors/project/project-not-found';
import type { AgentChangeMarkerRepository } from '../../ports/agent/agent-change-marker.repository';
import type { DocumentRepository } from '../../ports/file-tree/document.repository';
import type { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import type { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import type { ProjectRepository } from '../../ports/project/project.repository';
import type { UserRepository } from '../../ports/user/user.repository';
import type { Result } from '../../types/result';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { reviewQueueRefusal } from '../review/get-review-queue';
import { remembered } from '../review/review-names';
import { projectFile } from './agent-read-support';

/** Most marks one file shows: the latest changes win. */
export const AGENT_CHANGE_MARKERS_SHOWN = 500;

/** The stores the marks and their names come from. */
export interface ListAgentChangeMarkersDependencies {
  /** Projects, to tell a missing one apart. */
  readonly projects: Pick<ProjectRepository, 'findById'>;
  /** Memberships: every member sees the marks. */
  readonly members: Pick<ProjectMemberRepository, 'findByCompositeKey'>;
  /** The file tree. */
  readonly fileNodes: Pick<FileNodeRepository, 'findById'>;
  /** The file's live document. */
  readonly documents: Pick<DocumentRepository, 'findByFileNodeId'>;
  /** The marks. */
  readonly markers: Pick<AgentChangeMarkerRepository, 'listForDocument'>;
  /** Names of the people the agents acted for. */
  readonly users: Pick<UserRepository, 'findById'>;
}

/** Which file is open, and to whom. */
export interface ListAgentChangeMarkersInput {
  /** The signed-in user. */
  readonly actorId: UserId;
  /** The project. */
  readonly projectId: ProjectId;
  /** The file. */
  readonly fileNodeId: FileNodeId;
}

/** A mark with the name of the person the agent acted for. */
export interface NamedChangeMarker {
  /** The mark. */
  readonly marker: AgentChangeMarker;
  /** The person's display name; empty once the account is gone. */
  readonly userName: string;
}

/** Lists the text agents changed directly in a file, for whoever reads it in the editor. */
export class ListAgentChangeMarkers {
  /**
   * @param dependencies - The stores the marks and their names come from.
   */
  constructor(private readonly dependencies: ListAgentChangeMarkersDependencies) {}

  /**
   * Lists a file's marks.
   *
   * @param input - The member and the file.
   * @returns The marks, the latest change first and none for a binary file; not found for a missing project
   *   or file; or a refusal for a non-member.
   * @throws {Error} Only on a storage failure.
   */
  async execute({
    actorId,
    projectId,
    fileNodeId,
  }: ListAgentChangeMarkersInput): Promise<Result<NamedChangeMarker[], ProjectNotFoundError | PermissionDeniedError | FileNodeNotFoundError>> {
    const refusal = await reviewQueueRefusal(this.dependencies, projectId, actorId);
    if (refusal !== null) return { success: false, error: refusal };
    const file = await projectFile(this.dependencies, projectId, fileNodeId);
    if (file === null) return { success: false, error: new FileNodeNotFoundError(fileNodeId.value) };
    const document = await this.dependencies.documents.findByFileNodeId(file.id);
    const markers = document === null ? [] : await this.dependencies.markers.listForDocument(document.id, AGENT_CHANGE_MARKERS_SHOWN);
    const nameOf = remembered(async (id: UserId) => {
      const user = await this.dependencies.users.findById(id);
      return user?.displayName ?? '';
    });
    const named: NamedChangeMarker[] = [];
    for (const marker of markers) named.push({ marker, userName: await nameOf(marker.userId) });
    return { success: true, value: named };
  }
}
