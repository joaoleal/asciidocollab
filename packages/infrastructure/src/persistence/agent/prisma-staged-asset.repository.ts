import { Prisma } from '@prisma/client';
import type { PrismaClient, StagedAsset as StagedAssetRow } from '@prisma/client';
import { AgentGrantId, ProjectId, StagedAsset, StagedAssetId } from '@asciidocollab/domain';
import type { StagedAssetRepository } from '@asciidocollab/domain';

/** Most expired files one sweep removes; the next sweep takes the rest. */
const SWEEP_BATCH = 500;

/**
 * Builds the domain record of a row.
 *
 * @param row - A `staged_assets` row.
 * @returns The staged file.
 */
function toStagedAsset(row: StagedAssetRow): StagedAsset {
  return StagedAsset.create({
    id: StagedAssetId.create(row.id),
    projectId: ProjectId.create(row.projectId),
    grantId: AgentGrantId.create(row.grantId),
    mimeType: row.mimeType,
    sizeBytes: Number(row.sizeBytes),
    sha256: row.sha256,
    storageKey: row.storageKey,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
  });
}

/** Tells Prisma's "no such row" apart from every other failure. */
function isMissingRow(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025';
}

/**
 * Stores the records of staged files in `staged_assets`; a deleted project or grant takes its files' rows
 * with it, and a suggestion that named one keeps a null.
 */
export class PrismaStagedAssetRepository implements StagedAssetRepository {
  /**
   * @param prisma - Client for the instance database.
   */
  constructor(private readonly prisma: PrismaClient) {}

  /** @inheritdoc */
  async save(asset: StagedAsset): Promise<void> {
    await this.prisma.stagedAsset.create({
      data: {
        id: asset.id.value,
        projectId: asset.projectId.value,
        grantId: asset.grantId.value,
        mimeType: asset.mimeType,
        sizeBytes: BigInt(asset.sizeBytes),
        sha256: asset.sha256,
        storageKey: asset.storageKey,
        expiresAt: asset.expiresAt,
        createdAt: asset.createdAt,
      },
    });
  }

  /** @inheritdoc */
  async findById(projectId: ProjectId, id: StagedAssetId): Promise<StagedAsset | null> {
    const row = await this.prisma.stagedAsset.findFirst({ where: { id: id.value, projectId: projectId.value } });
    return row === null ? null : toStagedAsset(row);
  }

  /** @inheritdoc */
  async delete(id: StagedAssetId): Promise<StagedAsset | null> {
    return this.deleteWhere({ id: id.value });
  }

  /**
   * Deletes every expired row, each in its own statement, so of two sweeps at once each row goes to one.
   *
   * @param at - The sweep's current time.
   * @returns The rows this call deleted; at most a batch of them.
   * @throws {Error} Only on a storage failure.
   */
  async expireBefore(at: Date): Promise<StagedAsset[]> {
    const candidates = await this.prisma.stagedAsset.findMany({
      where: { expiresAt: { lte: at } },
      select: { id: true },
      orderBy: { expiresAt: 'asc' },
      take: SWEEP_BATCH,
    });
    const expired: StagedAsset[] = [];
    for (const { id } of candidates) {
      const deleted = await this.deleteWhere({ id, expiresAt: { lte: at } });
      if (deleted !== null) expired.push(deleted);
    }
    return expired;
  }

  /** Deletes one row if it matches, answering what this call deleted. */
  private async deleteWhere(where: Prisma.StagedAssetWhereUniqueInput): Promise<StagedAsset | null> {
    try {
      return toStagedAsset(await this.prisma.stagedAsset.delete({ where }));
    } catch (error) {
      if (isMissingRow(error)) return null;
      throw error;
    }
  }
}
