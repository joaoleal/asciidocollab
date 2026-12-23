import type { AgentChangeMarker } from '../../entities/agent/agent-change-marker';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import type { DocumentId } from '../../value-objects/ids/document-id';
import type { ProjectId } from '../../value-objects/ids/project-id';

/** When an agent last changed text directly. */
export interface LastDirectChange {
  /** The grant it acted under. */
  readonly grantId: AgentGrantId;
  /** When the change landed. */
  readonly appliedAt: Date;
}

/** Persistence for the marks on text agents changed directly. */
export interface AgentChangeMarkerRepository {
  /**
   * Stores the marks of one batch, all of them or none.
   *
   * @param markers - One mark per applied change.
   * @returns Resolves once stored.
   * @throws {Error} Only on a storage failure.
   */
  saveAll(markers: readonly AgentChangeMarker[]): Promise<void>;

  /**
   * Lists the latest marks of a document.
   *
   * @param documentId - The document opened in the editor.
   * @param limit - Most marks to return.
   * @returns The marks, the latest change first.
   * @throws {Error} Only on a storage failure.
   */
  listForDocument(documentId: DocumentId, limit: number): Promise<AgentChangeMarker[]>;

  /**
   * Tells which agents changed text of a project directly since a time, and when each did last.
   *
   * @param projectId - The project the text is in.
   * @param since - Earlier changes do not count.
   * @returns One entry per grant that changed something, in no order.
   * @throws {Error} Only on a storage failure.
   */
  listLastChanges(projectId: ProjectId, since: Date): Promise<LastDirectChange[]>;

  /**
   * Deletes the marks of changes made before a time.
   *
   * @param cutoff - Marks of earlier changes go.
   * @returns How many went.
   * @throws {Error} Only on a storage failure.
   */
  expireBefore(cutoff: Date): Promise<number>;
}
