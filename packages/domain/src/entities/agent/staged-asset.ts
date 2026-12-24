import { ValidationError } from '../../errors/common/validation-error';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { StagedAssetId } from '../../value-objects/ids/staged-asset-id';

/** How long a staged file is kept when nothing closes its suggestion or action first. */
export const STAGED_ASSET_LIFETIME_MS = 24 * 60 * 60 * 1000;

const SHA256_HEX = /^[0-9a-f]{64}$/;

/** The fields of a staged file. */
export interface StagedAssetData {
  /** Identifier, which the agent names in its suggestion. */
  readonly id: StagedAssetId;
  /** The project it was sent for. */
  readonly projectId: ProjectId;
  /** The grant of the agent that sent it. */
  readonly grantId: AgentGrantId;
  /** The type it passed the upload checks as. */
  readonly mimeType: string;
  /** Its size in bytes. */
  readonly sizeBytes: number;
  /** Lowercase hex digest of its bytes. */
  readonly sha256: string;
  /** Where its bytes are kept, outside every project's files. */
  readonly storageKey: string;
  /** When it is removed unless its suggestion or action closed first. */
  readonly expiresAt: Date;
  /** When it was sent. */
  readonly createdAt: Date;
}

/**
 * A binary file an agent sent for a suggestion or a pending action, checked like any upload but not yet in
 * the project. Its bytes live outside every project directory, so they never show in the file tree or in
 * git; it is removed when what it was sent for closes, or after a day.
 *
 * @invariant `sizeBytes` is a whole number of at least zero.
 * @invariant `sha256` is 64 lowercase hex characters.
 * @invariant `storageKey` and `mimeType` are not blank.
 */
export class StagedAsset {
  private constructor(private readonly data: StagedAssetData) {}

  /**
   * Validates the fields and builds the record, both for a new file and when loading a stored one.
   *
   * @param data - What the file is and where its bytes are.
   * @returns The record.
   * @throws {ValidationError} If a field breaks an invariant listed on the class.
   */
  static create(data: StagedAssetData): StagedAsset {
    if (!Number.isInteger(data.sizeBytes) || data.sizeBytes < 0) throw new ValidationError('A staged file has a size of zero bytes or more');
    if (!SHA256_HEX.test(data.sha256)) throw new ValidationError('A staged file carries the digest of its bytes');
    if (data.storageKey.trim() === '') throw new ValidationError('A staged file says where its bytes are');
    if (data.mimeType.trim() === '') throw new ValidationError('A staged file has a media type');
    return new StagedAsset({ ...data, expiresAt: new Date(data.expiresAt), createdAt: new Date(data.createdAt) });
  }

  /** @returns Identifier, which the agent names in its suggestion. */
  get id(): StagedAssetId {
    return this.data.id;
  }

  /** @returns The project it was sent for. */
  get projectId(): ProjectId {
    return this.data.projectId;
  }

  /** @returns The grant of the agent that sent it. */
  get grantId(): AgentGrantId {
    return this.data.grantId;
  }

  /** @returns The type it passed the upload checks as. */
  get mimeType(): string {
    return this.data.mimeType;
  }

  /** @returns Its size in bytes. */
  get sizeBytes(): number {
    return this.data.sizeBytes;
  }

  /** @returns Lowercase hex digest of its bytes. */
  get sha256(): string {
    return this.data.sha256;
  }

  /** @returns Where its bytes are kept. */
  get storageKey(): string {
    return this.data.storageKey;
  }

  /** @returns When it is removed unless its suggestion or action closed first. */
  get expiresAt(): Date {
    return new Date(this.data.expiresAt);
  }

  /** @returns When it was sent. */
  get createdAt(): Date {
    return new Date(this.data.createdAt);
  }

  /**
   * Tells whether the file is past its day.
   *
   * @param now - The current time.
   * @returns True at or after `expiresAt`.
   */
  isExpiredAt(now: Date): boolean {
    return now.getTime() >= this.data.expiresAt.getTime();
  }
}
