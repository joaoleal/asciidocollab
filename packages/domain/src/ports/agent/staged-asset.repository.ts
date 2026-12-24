import type { StagedAsset } from '../../entities/agent/staged-asset';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { StagedAssetId } from '../../value-objects/ids/staged-asset-id';

/** The records of files agents staged; their bytes are in a {@link StagedAssetStore}. */
export interface StagedAssetRepository {
  /**
   * Stores a new record.
   *
   * @param asset - The staged file.
   * @returns Resolves once stored.
   * @throws {Error} Only on a storage failure.
   */
  save(asset: StagedAsset): Promise<void>;

  /**
   * Loads a record within its project.
   *
   * @param projectId - The project the caller acts in; a file of another project is not found.
   * @param id - The staged file.
   * @returns The record, or null.
   * @throws {Error} Only on a storage failure.
   */
  findById(projectId: ProjectId, id: StagedAssetId): Promise<StagedAsset | null>;

  /**
   * Deletes a record.
   *
   * @param id - The staged file.
   * @returns The record this call deleted, or null when it was gone already.
   * @throws {Error} Only on a storage failure.
   */
  delete(id: StagedAssetId): Promise<StagedAsset | null>;

  /**
   * Deletes every record whose expiry is at or before a time.
   *
   * @param at - The sweep's current time.
   * @returns The records this call deleted, so their bytes can go too.
   * @throws {Error} Only on a storage failure.
   */
  expireBefore(at: Date): Promise<StagedAsset[]>;
}

/**
 * Keeps the bytes of staged files under a root outside every project directory, so they never show in a
 * file tree or a git working tree. Keys are the opaque values the caller made; a key that is not one of
 * those is refused.
 */
export interface StagedAssetStore {
  /**
   * Stores bytes under a new key.
   *
   * @param key - A fresh key.
   * @param bytes - The whole file.
   * @returns Resolves once written.
   * @throws {Error} On a storage failure or a malformed key.
   */
  put(key: string, bytes: Uint8Array): Promise<void>;

  /**
   * Reads the bytes under a key.
   *
   * @param key - The key they were put under.
   * @returns The bytes, or null when there are none.
   * @throws {Error} On a storage failure or a malformed key.
   */
  read(key: string): Promise<Buffer | null>;

  /**
   * Removes the bytes under a key; nothing there is no error.
   *
   * @param key - The key they were put under.
   * @returns Resolves once removed.
   * @throws {Error} On a storage failure or a malformed key.
   */
  remove(key: string): Promise<void>;

  /**
   * Removes everything stored at or before a time, whatever its key: a record deleted with its project or
   * its agent's access leaves bytes nobody can name any more.
   *
   * @param at - The latest time of storing that is removed.
   * @returns Resolves once they are removed.
   * @throws {Error} On a storage failure.
   */
  removeStoredBefore(at: Date): Promise<void>;
}
