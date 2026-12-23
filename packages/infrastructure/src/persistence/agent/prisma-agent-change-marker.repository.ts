import { PrismaClient } from '@prisma/client';
import { AgentChangeMarker, AgentChangeMarkerId, AgentGrantId, DocumentId, UserId } from '@asciidocollab/domain';
import type { AgentChangeMarkerRepository, LastDirectChange, ProjectId } from '@asciidocollab/domain';

/** Stores change markers in `agent_change_markers`; a deleted document takes its marks with it. */
export class PrismaAgentChangeMarkerRepository implements AgentChangeMarkerRepository {
  /** Wraps the shared Prisma client. */
  constructor(
    /** Client for the instance database. */
    private readonly prisma: PrismaClient,
  ) {}

  /**
   * Stores one batch's marks in one statement.
   *
   * @param markers - One mark per applied change.
   * @returns Resolves once stored.
   * @throws {Error} Only on a storage failure.
   */
  async saveAll(markers: readonly AgentChangeMarker[]): Promise<void> {
    if (markers.length === 0) return;
    await this.prisma.agentChangeMarker.createMany({
      data: markers.map((marker) => ({
        id: marker.id.value,
        documentId: marker.documentId.value,
        anchorRelPos: new Uint8Array(marker.anchorRelPos),
        grantId: marker.grantId.value,
        agentName: marker.agentName,
        userId: marker.userId.value,
        appliedAt: marker.appliedAt,
      })),
    });
  }

  /**
   * Lists the latest marks of a document.
   *
   * @param documentId - The document opened in the editor.
   * @param limit - Most marks to return.
   * @returns The marks, the latest change first.
   * @throws {Error} Only on a storage failure.
   */
  async listForDocument(documentId: DocumentId, limit: number): Promise<AgentChangeMarker[]> {
    const rows = await this.prisma.agentChangeMarker.findMany({
      where: { documentId: documentId.value },
      orderBy: [{ appliedAt: 'desc' }, { id: 'asc' }],
      take: limit,
    });
    return rows.map((row) =>
      AgentChangeMarker.create({
        id: AgentChangeMarkerId.create(row.id),
        documentId: DocumentId.create(row.documentId),
        anchorRelPos: new Uint8Array(row.anchorRelPos),
        grantId: AgentGrantId.create(row.grantId),
        agentName: row.agentName,
        userId: UserId.create(row.userId),
        appliedAt: row.appliedAt,
      }),
    );
  }

  /**
   * Tells which agents changed text of a project directly since a time.
   *
   * @param projectId - The project the text is in.
   * @param since - Earlier changes do not count.
   * @returns Each grant that changed something, with the time of its last change.
   * @throws {Error} Only on a storage failure.
   */
  async listLastChanges(projectId: ProjectId, since: Date): Promise<LastDirectChange[]> {
    const rows = await this.prisma.agentChangeMarker.groupBy({
      by: ['grantId'],
      where: { appliedAt: { gte: since }, document: { fileNode: { projectId: projectId.value } } },
      _max: { appliedAt: true },
    });
    return rows.flatMap(({ grantId, _max: { appliedAt } }) => (appliedAt === null ? [] : [{ grantId: AgentGrantId.create(grantId), appliedAt }]));
  }

  /**
   * Deletes old marks.
   *
   * @param cutoff - Marks of earlier changes go.
   * @returns How many went.
   * @throws {Error} Only on a storage failure.
   */
  async expireBefore(cutoff: Date): Promise<number> {
    const { count } = await this.prisma.agentChangeMarker.deleteMany({ where: { appliedAt: { lt: cutoff } } });
    return count;
  }
}
