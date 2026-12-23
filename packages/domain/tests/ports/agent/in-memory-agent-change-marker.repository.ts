import type { AgentChangeMarker } from '../../../src/entities/agent/agent-change-marker';
import type { AgentChangeMarkerRepository, LastDirectChange } from '../../../src/ports/agent/agent-change-marker.repository';
import type { DocumentId } from '../../../src/value-objects/ids/document-id';
import type { ProjectId } from '../../../src/value-objects/ids/project-id';

/** Change markers in a `Map` keyed by id, for domain tests. */
export class InMemoryAgentChangeMarkerRepository implements AgentChangeMarkerRepository {
  private readonly storage = new Map<string, AgentChangeMarker>();

  /**
   * @param projectOf - Tells which project a document is in; by default none is in any.
   */
  constructor(private readonly projectOf: (documentId: DocumentId) => ProjectId | null = () => null) {}

  async saveAll(markers: readonly AgentChangeMarker[]): Promise<void> {
    for (const marker of markers) this.storage.set(marker.id.value, marker);
  }

  async listForDocument(documentId: DocumentId, limit: number): Promise<AgentChangeMarker[]> {
    return [...this.storage.values()]
      .filter((marker) => marker.documentId.equals(documentId))
      .toSorted((a, b) => b.appliedAt.getTime() - a.appliedAt.getTime())
      .slice(0, limit);
  }

  async listLastChanges(projectId: ProjectId, since: Date): Promise<LastDirectChange[]> {
    const last = new Map<string, LastDirectChange>();
    for (const { documentId, grantId, appliedAt } of this.storage.values()) {
      if (this.projectOf(documentId)?.equals(projectId) !== true || appliedAt.getTime() < since.getTime()) continue;
      const known = last.get(grantId.value);
      if (known === undefined || known.appliedAt.getTime() < appliedAt.getTime()) last.set(grantId.value, { grantId, appliedAt });
    }
    return [...last.values()];
  }

  async expireBefore(cutoff: Date): Promise<number> {
    const old = [...this.storage.values()].filter((marker) => marker.appliedAt.getTime() < cutoff.getTime());
    for (const marker of old) this.storage.delete(marker.id.value);
    return old.length;
  }
}
