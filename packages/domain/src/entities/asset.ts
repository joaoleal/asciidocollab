import { FileNodeId } from '../value-objects/ids/file-node-id';
import { MimeType } from '../value-objects/files/mime-type';

const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * Represents a binary file asset linked to a FileNode.
 *
 * Asset.id is a foreign key to FileNode.id — there is exactly one Asset
 * per FileNode of type 'file'. ProjectId, name, and path are on the
 * associated FileNode and must not be duplicated here..
 *
 * @invariant `sizeBytes` must be >= 0 (zero-byte files are permitted).
 * @invariant `sha256`, when known, is 64 lowercase hex characters.
 */
export class Asset {
  /**
   * @throws {Error} If `sizeBytes` is negative or `sha256` is not lowercase hex of the right length.
   */
  constructor(
    /** FileNode id that owns this asset (FK + PK). */
    public readonly id: FileNodeId,
    /** MIME type of the asset. */
    public readonly mimeType: MimeType,
    /** File size in bytes. Must be >= 0. */
    public readonly sizeBytes: bigint,
    /** Timestamp of upload. Defaults to the current time. */
    public readonly uploadedAt: Date = new Date(),
    /** Timestamp of the last metadata update, or null if never updated. */
    public readonly updatedAt: Date | null = null,
    /**
     * Hex digest of the stored bytes, written by the writer that computed it; null when a writer of the
     * bytes did not, so the next read computes and saves it.
     */
    public readonly sha256: string | null = null,
  ) {
    if (this.sizeBytes < 0n) {
      throw new Error('Asset sizeBytes must be >= 0');
    }
    if (this.sha256 !== null && !SHA256_HEX.test(this.sha256)) {
      throw new Error('Asset sha256 must be 64 lowercase hex characters');
    }
  }

  /**
   * Records the digest of the bytes as they are now, keeping every other field.
   *
   * @param sha256 - Lowercase hex digest of the stored bytes.
   * @returns A copy carrying the digest.
   * @throws {Error} If the digest is not 64 lowercase hex characters.
   */
  withSha256(sha256: string): Asset {
    return new Asset(this.id, this.mimeType, this.sizeBytes, this.uploadedAt, this.updatedAt, sha256);
  }
}
