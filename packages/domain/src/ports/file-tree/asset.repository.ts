import { Asset } from '../../entities/asset';
import { FileNodeId } from '../../value-objects/ids/file-node-id';

/**
 * Repository interface for managing Asset persistence.
 *
 * Asset.id is a foreign key to FileNode.id (1:1). Uniqueness of the
 * storage path within a project is guaranteed by the FileNode path
 * uniqueness constraint — the Asset layer does not duplicate projectId
 * or storagePath.
 */
export interface AssetRepository {
  /**
   * Finds an asset by its FileNode id.
   *
   * @param id - The FileNode id that owns the asset.
   * @returns The asset if found, null otherwise.
   */
  findById(id: FileNodeId): Promise<Asset | null>;

  /**
   * Finds every asset belonging to the given FileNode ids.
   *
   * Exists for the callers that walk a whole tree: asking one id at a time turns
   * a copy or an export of a project full of images into one round trip per
   * image, in sequence, inside a single request.
   *
   * @param ids - The FileNode ids whose assets are wanted.
   * @returns The assets that exist, in no guaranteed order; ids with no asset are absent.
   */
  findByIds(ids: readonly FileNodeId[]): Promise<Asset[]>;

  /**
   * Persists an asset entity.
   *
   * @param asset - The asset entity to save.
   * @returns Resolves when the save completes.
   * @throws {Error} If an asset with the same id already exists (1:1 FK constraint).
   */
  save(asset: Asset): Promise<void>;

  /**
   * Stores what a binary file is after its bytes were written again: its type, size and digest, the
   * digest null unless the writer computed it from the bytes it wrote, so the next read computes it.
   * Creates the record when there is none.
   *
   * @param asset - The record as it should now be stored.
   * @returns Resolves when stored.
   * @throws {Error} Only on a storage failure.
   */
  replace(asset: Asset): Promise<void>;

  /**
   * Stores the digest a reader computed for an asset whose writer left it empty. Changes nothing else, so
   * it cannot undo a concurrent writer's metadata.
   *
   * @param id - The asset's file node.
   * @param sha256 - Lowercase hex digest of the bytes read.
   * @returns Resolves when stored; does nothing when the asset no longer exists.
   * @throws {Error} Only on a storage failure.
   */
  recordSha256(id: FileNodeId, sha256: string): Promise<void>;

  /**
   * Removes an asset by its FileNode id.
   *
   * @param id - The FileNode id of the asset to delete.
   * @returns Resolves when the deletion completes.
   */
  delete(id: FileNodeId): Promise<void>;
}
