import type { AgentFileActivityStore } from '../../ports/live/agent-file-activity-store';
import type { DocumentRepository } from '../../ports/file-tree/document.repository';
import type { Clock } from '../../ports/time/clock';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { ProjectId } from '../../value-objects/ids/project-id';

/** An agent's request in a project, as the API reports it. */
export interface AgentFileActivityReport {
  /** The project; the API has checked the grant may read it and the file is in it. */
  readonly projectId: ProjectId;
  /** The grant the agent acts under. */
  readonly grantId: AgentGrantId;
  /** The file, or null for a request that names none, such as a listing or a search. */
  readonly fileNodeId: FileNodeId | null;
}

/** What recording a request needs. */
export interface RecordAgentFileActivityDependencies {
  /** Agent file activity. */
  readonly activity: AgentFileActivityStore;
  /** Finds the live document of a text file. */
  readonly documents: Pick<DocumentRepository, 'findByFileNodeId'>;
  /** The time of the request. */
  readonly clock: Clock;
}

/**
 * Records that an agent used a file, which keeps the file's revision journal for ten minutes and puts the
 * agent in the project's "active now" list. A binary file has no live document, and a request that names no
 * file has nothing to keep, so both only count for the list.
 */
export class RecordAgentFileActivityUseCase {
  /**
   * @param deps - The activity store, the document lookup and the clock.
   */
  constructor(private readonly deps: RecordAgentFileActivityDependencies) {}

  /**
   * Records one request.
   *
   * @param report - The project, grant and file.
   * @returns Once recorded.
   * @throws {Error} Only on a storage failure.
   */
  async execute(report: AgentFileActivityReport): Promise<void> {
    const document = report.fileNodeId === null ? null : await this.deps.documents.findByFileNodeId(report.fileNodeId);
    await this.deps.activity.touch(
      {
        projectId: report.projectId,
        grantId: report.grantId,
        fileNodeId: report.fileNodeId,
        document: document === null ? null : { projectId: report.projectId, yjsStateId: document.yjsStateId },
      },
      this.deps.clock.now(),
    );
  }
}
