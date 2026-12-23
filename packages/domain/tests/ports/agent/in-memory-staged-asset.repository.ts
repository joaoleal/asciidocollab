import type { StagedAsset } from '../../../src/entities/agent/staged-asset';
import type { StagedAssetRepository, StagedAssetStore } from '../../../src/ports/agent/staged-asset.repository';
import type { ProjectId } from '../../../src/value-objects/ids/project-id';
import type { StagedAssetId } from '../../../src/value-objects/ids/staged-asset-id';

/** Staged-file records in a `Map` keyed by the id's value. */
export class InMemoryStagedAssetRepository implements StagedAssetRepository {
  readonly records = new Map<string, StagedAsset>();

  /** @inheritdoc */
  async save(asset: StagedAsset): Promise<void> {
    this.records.set(asset.id.value, asset);
  }

  /** @inheritdoc */
  async findById(projectId: ProjectId, id: StagedAssetId): Promise<StagedAsset | null> {
    const found = this.records.get(id.value);
    return found !== undefined && found.projectId.equals(projectId) ? found : null;
  }

  /** @inheritdoc */
  async delete(id: StagedAssetId): Promise<StagedAsset | null> {
    const found = this.records.get(id.value) ?? null;
    this.records.delete(id.value);
    return found;
  }

  /** @inheritdoc */
  async expireBefore(at: Date): Promise<StagedAsset[]> {
    const expired = [...this.records.values()].filter((asset) => asset.isExpiredAt(at));
    for (const asset of expired) this.records.delete(asset.id.value);
    return expired;
  }
}

/** Staged bytes in a `Map` keyed by their key. */
export class InMemoryStagedAssetStore implements StagedAssetStore {
  readonly files = new Map<string, Buffer>();
  private readonly storedAt = new Map<string, number>();

  /**
   * @param now - Reads the time bytes are stored at.
   */
  constructor(private readonly now: () => Date = () => new Date()) {}

  /** @inheritdoc */
  async put(key: string, bytes: Uint8Array): Promise<void> {
    this.files.set(key, Buffer.from(bytes));
    this.storedAt.set(key, this.now().getTime());
  }

  /** @inheritdoc */
  async read(key: string): Promise<Buffer | null> {
    const found = this.files.get(key);
    return found === undefined ? null : Buffer.from(found);
  }

  /** @inheritdoc */
  async remove(key: string): Promise<void> {
    this.files.delete(key);
  }

  /** @inheritdoc */
  async removeStoredBefore(at: Date): Promise<void> {
    for (const [key, storedAt] of this.storedAt) if (storedAt <= at.getTime()) this.files.delete(key);
  }
}
