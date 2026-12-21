import type { AgentRefusedError } from '../../errors/agent/agent-refused';
import type { FileGoneError } from '../../errors/agent/file-gone';
import type { CollaborativeDocumentUnavailableError } from '../../errors/content/collaborative-document-unavailable';
import type { AgentInFile } from '../../ports/storage/collaborative-document-service';
import type { Result } from '../../types/result';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import { agentPath, settleRead, type AgentReadRequest } from './agent-read-support';
import type { AgentSessionDependencies } from './agent-session-support';
import { readableFile } from './read-file-changes';
import { authorNames } from './report-concurrent-changes';

/** Who is in a file, by display name only. */
export interface NamedFilePresence {
  /** The people who have it open, with the line each is in; null when they have no cursor in it. */
  readonly people: readonly { readonly displayName: string; readonly line: number | null }[];
  /** The agents that work on it, with the regions they claimed. */
  readonly agents: readonly AgentInFile[];
}

/** Which file is asked about. */
export interface ListFilePresenceInput {
  /** The project named by the request. */
  readonly projectId: ProjectId;
  /** The file named by the request. */
  readonly fileNodeId: FileNodeId;
}

/** Tells an agent who is in a file, and where. */
export class ListFilePresence {
  /**
   * @param dependencies - The stores and services edit sessions touch.
   */
  constructor(private readonly dependencies: AgentSessionDependencies) {}

  /**
   * Lists them.
   *
   * @param request - The grant and request origin.
   * @param input - The file and the project it is in.
   * @returns The people and the agents; a refusal; that the file is gone; or that the live side did not answer.
   * @throws {Error} Only on a storage failure.
   */
  async execute(
    request: AgentReadRequest,
    { projectId, fileNodeId }: ListFilePresenceInput,
  ): Promise<Result<NamedFilePresence, AgentRefusedError | FileGoneError | CollaborativeDocumentUnavailableError>> {
    const target = await readableFile(this.dependencies, request, projectId, fileNodeId);
    if (!target.success) return target;
    const { file, grant } = target.value;
    const present = await this.dependencies.collaboration.presence(projectId, file.id);
    if (!present.success) return present;
    const nameOf = authorNames(this.dependencies);
    const people: { displayName: string; line: number | null }[] = [];
    for (const { userId, line } of present.value.people) {
      const { displayName } = await nameOf({ kind: 'user', userId, grantId: null });
      people.push({ displayName, line });
    }
    await settleRead(this.dependencies, request, grant, {
      projectId,
      file,
      operation: 'presence',
      details: { fileNodeId: file.id.value, path: agentPath(file) },
    });
    return { success: true, value: { people, agents: present.value.agents } };
  }
}
