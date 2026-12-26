import { FilePath } from '@asciidocollab/domain';
import type { Asset, AssetRepository, FileNodeId, StagedFile } from '@asciidocollab/domain';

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

/**
 * A local, minimal in-memory `AssetRepository` fake for this app's tests. See
 * `in-memory-git-operation-repository.ts`'s class docs for why this app keeps its own fakes
 * rather than reusing `packages/domain/tests`'.
 */
export class InMemoryAssetRepository implements AssetRepository {
  private readonly storage = new Map<string, Asset>();

  async findById(id: FileNodeId): Promise<Asset | null> {
    return this.storage.get(id.value) ?? null;
  }

  async findByIds(ids: readonly FileNodeId[]): Promise<Asset[]> {
    const found: Asset[] = [];
    for (const id of ids) {
      const asset = this.storage.get(id.value);
      if (asset !== undefined) found.push(asset);
    }
    return found;
  }

  async save(asset: Asset): Promise<void> {
    if (this.storage.has(asset.id.value)) {
      throw new Error(`Asset for FileNode ${asset.id.value} already exists`);
    }
    this.storage.set(asset.id.value, asset);
  }

  async replace(asset: Asset): Promise<void> {
    this.storage.set(asset.id.value, asset);
  }

  /** Stages, places and stores the record while the stored digest is the expected one; the worker never calls it. */
  async replaceIfSha256(asset: Asset, expectedSha256: string, stage: (path: FilePath) => Promise<StagedFile>): Promise<boolean> {
    if (this.storage.get(asset.id.value)?.sha256 !== expectedSha256) return false;
    const staged = await stage(FilePath.create('/unrecorded'));
    const placed = await staged.place();
    this.storage.set(asset.id.value, asset);
    await placed.keep();
    return true;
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

  async delete(id: FileNodeId): Promise<void> {
    this.storage.delete(id.value);
  }
}
