import { PrismaClient } from '@prisma/client';
import { Asset, FileNodeId, MimeType, AssetRepository } from '@asciidocollab/domain';
import type { PlacedFile, StagedFile } from '@asciidocollab/domain';
import pino from 'pino';

const logger = pino({ name: 'prisma-asset-repository' });

/**
 * Longest a conditional replacement may hold its asset's row, in ms: long enough to stage a file of the
 * largest upload size; a writer waiting for the row counts its wait in it too.
 */
const REPLACE_HOLD_TIMEOUT_MS = 30_000;

/**
 * Time a conditional replacement must still have left on its hold to put its staged bytes in place, in ms.
 * Placing and committing take milliseconds; this margin keeps the database from ending the hold after the
 * bytes are placed, which would leave them under the old digest.
 */
const PLACE_MARGIN_MS = 5000;

/** How long a conditional replacement may hold its row; the defaults suit production, tests shorten them. */
export interface AssetReplaceHold {
  /** Longest the row is held, in ms; the database ends the transaction after it. */
  readonly timeoutMs: number;
  /** Time that must still be left on the hold to place the staged bytes, in ms. */
  readonly placeMarginMs: number;
}

/**
 * Prisma-backed implementation of the `AssetRepository` interface.
 * Asset.id is a FK to FileNode.id (1:1). ProjectId, filename, and path
 * are on the associated FileNode and are not duplicated here.
 */
export class PrismaAssetRepository implements AssetRepository {
  /** Creates a new PrismaAssetRepository. */
  constructor(
    private readonly prisma: PrismaClient,
    /** How long a conditional replacement may hold its row. */
    private readonly hold: AssetReplaceHold = { timeoutMs: REPLACE_HOLD_TIMEOUT_MS, placeMarginMs: PLACE_MARGIN_MS },
  ) {}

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
   * Matches the row on the expected digest in a conditional update, which locks it, stages the new bytes
   * beside the file while it is locked, renames them into place and commits; once committed, the old bytes
   * are dropped. A concurrent replacement waits for the lock and then finds the digest changed (PostgreSQL
   * re-reads a row updated under it), so it is refused without staging. Bytes are placed only while the
   * hold has `placeMarginMs` left, so the database never ends it after they are in place; when the commit
   * fails all the same, the old bytes are renamed back. A reader may see the new bytes under the old digest
   * between the rename and the commit, never the other way round, so a writer working from that digest is
   * refused rather than overwriting bytes it never read. Once committed the replacement stands: a failure to
   * drop the old bytes is logged and leaves their copy beside the file, never undoes it. Two windows remain: a process that dies between
   * the rename and the commit leaves the new bytes under the old digest, and a commit that fails after the
   * database already released the row lets another replacement in before the old bytes are back.
   *
   * @param asset - The record as it should be stored, with the new digest.
   * @param expectedSha256 - The digest the writer read.
   * @param stage - Writes the new bytes beside the file.
   * @returns Whether the record was replaced.
   * @throws {Error} Whatever `stage` throws, or a database failure; the record and the bytes are then as they were.
   */
  async replaceIfSha256(asset: Asset, expectedSha256: string, stage: () => Promise<StagedFile>): Promise<boolean> {
    const { id, ...fields } = toPersistenceAsset(asset);
    const { timeoutMs, placeMarginMs } = this.hold;
    let staging: Promise<StagedFile> | undefined;
    let placing: Promise<PlacedFile> | undefined;
    let replaced: boolean;
    try {
      replaced = await this.prisma.$transaction(
        async (transaction) => {
          const startedAt = Date.now();
          const matched = await transaction.asset.updateMany({ where: { id, sha256: expectedSha256 }, data: fields });
          if (matched.count === 0) return false;
          staging = stage();
          const staged = await staging;
          if (Date.now() - startedAt > timeoutMs - placeMarginMs) {
            throw new Error(`Staging the new bytes held the asset row past ${timeoutMs - placeMarginMs} ms; nothing was replaced`);
          }
          placing = staged.place();
          await placing;
          return true;
        },
        { timeout: timeoutMs },
      );
    } catch (error) {
      await putBack(staging, () => placing);
      throw error;
    }
    const placed = await placing;
    await placed?.keep().catch((error: unknown) => {
      logger.warn({ err: error, assetId: id }, 'The replaced bytes were committed but their old copy could not be dropped; a backup is left beside the file');
    });
    return replaced;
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

/**
 * Leaves the file as it was after a replacement that did not commit: placed bytes are undone, staged ones
 * discarded. Waits for a staging the database gave up on, since the transaction's callback goes on running
 * after a timeout; that callback places nothing then, its hold having run out.
 *
 * @param staging - The staging, when it was started.
 * @param placing - Reads the placing once the staging settled, when it was started.
 * @returns Resolves once the file is as it was.
 * @throws {Error} Only on a storage failure while putting it back.
 */
async function putBack(staging: Promise<StagedFile> | undefined, placing: () => Promise<PlacedFile> | undefined): Promise<void> {
  const staged = await staging?.catch(() => undefined);
  const started = placing();
  if (started === undefined) {
    await staged?.discard();
    return;
  }
  const placed = await started.catch(() => undefined);
  await placed?.undo();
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
