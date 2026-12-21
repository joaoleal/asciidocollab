import type { AgentChangeMarker } from '../../../src/entities/agent/agent-change-marker';
import type { AgentChangeMarkerRepository } from '../../../src/ports/agent/agent-change-marker.repository';
import type { DocumentId } from '../../../src/value-objects/ids/document-id';

/** Change markers in a `Map` keyed by id, for domain tests. */
export class InMemoryAgentChangeMarkerRepository implements AgentChangeMarkerRepository {
  private readonly storage = new Map<string, AgentChangeMarker>();

  async saveAll(markers: readonly AgentChangeMarker[]): Promise<void> {
    for (const marker of markers) this.storage.set(marker.id.value, marker);
  }

  async listForDocument(documentId: DocumentId, limit: number): Promise<AgentChangeMarker[]> {
    return [...this.storage.values()]
      .filter((marker) => marker.documentId.equals(documentId))
      .toSorted((a, b) => b.appliedAt.getTime() - a.appliedAt.getTime())
      .slice(0, limit);
  }

  async expireBefore(cutoff: Date): Promise<number> {
    const old = [...this.storage.values()].filter((marker) => marker.appliedAt.getTime() < cutoff.getTime());
    for (const marker of old) this.storage.delete(marker.id.value);
    return old.length;
  }
}
