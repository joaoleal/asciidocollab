import { Asset } from '../../../src/entities/asset';
import { FileNodeId } from '../../../src/value-objects/ids/file-node-id';
import { AssetRepository } from '../../../src/ports/file-tree/asset.repository';
import { FileNodeRepository } from '../../../src/ports/file-tree/file-node.repository';
import { FilePath } from '../../../src/value-objects/files/file-path';
import type { StagedFile } from '../../../src/ports/storage/project-file-store';

/** Whether a stored asset is still as a reader found it: no digest yet, the same type, size and times. */
function unchangedSince(stored: Asset, read: Asset): boolean {
  return (
    stored.sha256 === null &&
    stored.mimeType.value === read.mimeType.value &&
    stored.sizeBytes === read.sizeBytes &&
    stored.uploadedAt.getTime() === read.uploadedAt.getTime() &&
    (stored.updatedAt?.getTime() ?? null) === (read.updatedAt?.getTime() ?? null)
  );
}

/** In-memory implementation of AssetRepository for use in tests. */
export class InMemoryAssetRepository implements AssetRepository {
  /** Takes the tree that knows each file's path, for a test whose staged bytes have to land there. */
  constructor(private readonly fileNodes?: Pick<FileNodeRepository, 'findById'>) {}

  private readonly storage = new Map<string, Asset>();
  /** The last conditional replacement of each asset, which the next one waits for, as a row lock would. */
  private readonly held = new Map<string, Promise<unknown>>();

  /** Returns the asset with the given FileNode id, or null if not found. */
  async findById(id: FileNodeId): Promise<Asset | null> {
    return this.storage.get(id.value) ?? null;
  }

  /** Returns the assets that exist for the given FileNode ids; unknown ids are absent. */
  async findByIds(ids: readonly FileNodeId[]): Promise<Asset[]> {
    const found: Asset[] = [];
    for (const id of ids) {
      const asset = this.storage.get(id.value);
      if (asset !== undefined) found.push(asset);
    }
    return found;
  }

  /**
   * Inserts the asset. Throws if an asset with the same FileNode id already
   * exists, mirroring the database-level PK + FK uniqueness constraint.
   */
  async save(asset: Asset): Promise<void> {
    if (this.storage.has(asset.id.value)) {
      throw new Error(
        `Asset for FileNode ${asset.id.value} already exists — Asset.id is a unique FK to FileNode.id`,
      );
    }
    this.storage.set(asset.id.value, asset);
  }

  /** Stores the record whether or not one is there. */
  async replace(asset: Asset): Promise<void> {
    this.storage.set(asset.id.value, asset);
  }

  /**
   * Stages, places and stores the record while the stored digest is the expected one, one replacement of
   * an asset at a time, as the database's row lock serializes them.
   */
  async replaceIfSha256(asset: Asset, expectedSha256: string, stage: (path: FilePath) => Promise<StagedFile>): Promise<boolean> {
    const key = asset.id.value;
    const before = this.held.get(key) ?? Promise.resolve();
    const swap = before.then(async () => {
      if (this.storage.get(key)?.sha256 !== expectedSha256) return false;
      const node = await this.fileNodes?.findById(asset.id);
      const staged = await stage(node?.path ?? FilePath.create('/unrecorded'));
      const placed = await staged.place();
      this.storage.set(key, asset);
      await placed.keep();
      return true;
    });
    this.held.set(key, swap.catch(() => undefined));
    return swap;
  }

  /**
   * Stores a copy carrying the digest while the stored asset is still the one read (compared field by
   * field, never by instance); anything else is left as it is.
   */
  async recordSha256(read: Asset, sha256: string): Promise<boolean> {
    const asset = this.storage.get(read.id.value);
    if (asset === undefined || !unchangedSince(asset, read)) return false;
    this.storage.set(read.id.value, asset.withSha256(sha256));
    return true;
  }

  /** Removes the asset with the given FileNode id from memory. */
  async delete(id: FileNodeId): Promise<void> {
    this.storage.delete(id.value);
  }
}
