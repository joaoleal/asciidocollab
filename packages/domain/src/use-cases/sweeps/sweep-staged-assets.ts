import { STAGED_ASSET_LIFETIME_MS } from '../../entities/agent/staged-asset';
import type { StagedAssetRepository, StagedAssetStore } from '../../ports/agent/staged-asset.repository';
import type { Clock } from '../../ports/time/clock';
import type { StagedAssetId } from '../../value-objects/ids/staged-asset-id';

/** What a sweep of staged files touches. */
export interface SweepStagedAssetsDependencies {
  /** The records. */
  readonly assets: Pick<StagedAssetRepository, 'expireBefore'>;
  /** The bytes. */
  readonly store: Pick<StagedAssetStore, 'remove' | 'removeStoredBefore'>;
  /** The time of the sweep. */
  readonly clock: Clock;
}

/** What removing one staged file touches. */
export interface DiscardStagedAssetDependencies {
  /** The records. */
  readonly assets: Pick<StagedAssetRepository, 'delete'>;
  /** The bytes. */
  readonly store: Pick<StagedAssetStore, 'remove'>;
}

/**
 * Removes a staged file because the suggestion or action it was sent for closed. The record goes first, so
 * nothing can use it any more; bytes left behind by a failure in between belong to no record and are never
 * read.
 *
 * @param dependencies - The records and the bytes.
 * @param id - The staged file.
 * @returns Resolves once it is gone; a file that is gone already is no error.
 * @throws {Error} Only on a storage failure.
 */
export async function discardStagedAsset(dependencies: DiscardStagedAssetDependencies, id: StagedAssetId): Promise<void> {
  const removed = await dependencies.assets.delete(id);
  if (removed !== null) await dependencies.store.remove(removed.storageKey);
}

/**
 * Removes the files agents staged whose day is over, with their bytes, and the bytes as old whose record
 * went with a deleted project or account.
 */
export class SweepStagedAssetsUseCase {
  /**
   * @param deps - The records, the bytes and the clock.
   */
  constructor(private readonly deps: SweepStagedAssetsDependencies) {}

  /**
   * Runs one sweep.
   *
   * @returns How many staged files were removed.
   * @throws {Error} Only on a storage failure.
   */
  async execute(): Promise<number> {
    const { assets, store, clock } = this.deps;
    const now = clock.now();
    const expired = await assets.expireBefore(now);
    for (const asset of expired) await store.remove(asset.storageKey);
    await store.removeStoredBefore(new Date(now.getTime() - STAGED_ASSET_LIFETIME_MS));
    return expired.length;
  }
}
