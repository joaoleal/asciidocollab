import { PrismaClient } from '@prisma/client';
import { Asset, FileNodeId, MimeType, AssetRepository } from '@asciidocollab/domain';

/**
 * Longest a conditional replacement may hold its asset's row, in ms: long enough to write a file of the
 * largest upload size; a writer waiting for the row counts its wait in it too.
 */
const REPLACE_HOLD_TIMEOUT_MS = 30_000;

/**
 * Prisma-backed implementation of the `AssetRepository` interface.
 * Asset.id is a FK to FileNode.id (1:1). ProjectId, filename, and path
 * are on the associated FileNode and are not duplicated here.
 */
export class PrismaAssetRepository implements AssetRepository {
  /** Creates a new PrismaAssetRepository. */
  constructor(private readonly prisma: PrismaClient) {}

  /** Finds an asset by its FileNode id. */
  async findById(id: FileNodeId): Promise<Asset | null> {
    const record = await this.prisma.asset.findUnique({ where: { id: id.value } });
    return record ? toDomainAsset(record) : null;
  }

  /** Finds every asset belonging to the given FileNode ids, in one query. */
  async findByIds(ids: readonly FileNodeId[]): Promise<Asset[]> {
    if (ids.length === 0) return [];
    const records = await this.prisma.asset.findMany({
      where: { id: { in: ids.map((id) => id.value) } },
    });
    return records.map(toDomainAsset);
  }

  /** Persists an asset entity via upsert. */
  async save(asset: Asset): Promise<void> {
    await this.prisma.asset.upsert({
      where: { id: asset.id.value },
      create: toPersistenceAsset(asset),
      update: toPersistenceAsset(asset),
    });
  }

  /**
   * Stores what the asset is after its bytes were written again, creating the row when there is none.
   *
   * @param asset - The record as it should now be stored.
   * @returns Resolves when stored.
   * @throws {Error} Only on a database failure.
   */
  async replace(asset: Asset): Promise<void> {
    await this.save(asset);
  }

  /**
   * Matches the row on the expected digest in a conditional update, which locks it, runs the write while
   * it is locked, and commits. A concurrent replacement waits for the lock and then finds the digest
   * changed (PostgreSQL re-reads a row updated under it), so it is refused without writing; a failed write
   * rolls the update back.
   *
   * @param asset - The record as it should be stored, with the new digest.
   * @param expectedSha256 - The digest the writer read.
   * @param write - Puts the new bytes in place.
   * @returns Whether the record was replaced.
   * @throws {Error} Whatever `write` throws, or a database failure.
   */
  async replaceIfSha256(asset: Asset, expectedSha256: string, write: () => Promise<void>): Promise<boolean> {
    const { id, ...fields } = toPersistenceAsset(asset);
    return this.prisma.$transaction(
      async (transaction) => {
        const matched = await transaction.asset.updateMany({ where: { id, sha256: expectedSha256 }, data: fields });
        if (matched.count === 0) return false;
        await write();
        return true;
      },
      { timeout: REPLACE_HOLD_TIMEOUT_MS },
    );
  }

  /**
   * Stores a reader's digest in one conditional update, matched on the row as the reader read it (no
   * digest yet, the same type, size and times), so a writer's save in between makes it a no-op, as does a
   * deleted asset.
   *
   * @param read - The asset as the reader found it.
   * @param sha256 - Lowercase hex digest of the bytes read.
   * @returns Whether the digest was stored.
   * @throws {Error} Only on a database failure.
   */
  async recordSha256(read: Asset, sha256: string): Promise<boolean> {
    const recorded = await this.prisma.asset.updateMany({
      where: {
        id: read.id.value,
        sha256: null,
        mimeType: read.mimeType.value,
        sizeBytes: read.sizeBytes,
        uploadedAt: read.uploadedAt,
        updatedAt: read.updatedAt,
      },
      data: { sha256 },
    });
    return recorded.count > 0;
  }

  /**
   * Removes an asset row; `deleteMany` so an already-missing row is a no-op.
   *
   * @param id - The asset's file node.
   * @returns Resolves when removed.
   * @throws {Error} Only on a database failure.
   */
  async delete(id: FileNodeId): Promise<void> {
    await this.prisma.asset.deleteMany({ where: { id: id.value } });
  }
}

type AssetRecord = {
  id: string;
  mimeType: string;
  sizeBytes: bigint;
  uploadedAt: Date;
  updatedAt: Date | null;
  sha256: string | null;
};

function toDomainAsset(record: AssetRecord): Asset {
  return new Asset(
    FileNodeId.create(record.id),
    MimeType.create(record.mimeType),
    record.sizeBytes,
    record.uploadedAt,
    record.updatedAt,
    record.sha256,
  );
}

function toPersistenceAsset(asset: Asset): AssetRecord {
  return {
    id: asset.id.value,
    mimeType: asset.mimeType.value,
    sizeBytes: asset.sizeBytes,
    uploadedAt: asset.uploadedAt,
    updatedAt: asset.updatedAt,
    sha256: asset.sha256,
  };
}
