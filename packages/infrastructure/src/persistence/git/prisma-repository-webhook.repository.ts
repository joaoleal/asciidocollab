import type { GitProvider as GitProviderColumn, GitRepositoryWebhookStatus } from '@prisma/client';
import {
  GitRepositoryId,
  ProjectId,
  REPOSITORY_WEBHOOK_FAILURE_REASONS,
  RepositoryWebhook,
  RepositoryWebhookId,
  type RepositoryWebhookFailureReason,
  type RepositoryWebhookRepository,
} from '@asciidocollab/domain';
import { SessionEncryption } from '../../services/session-encryption';
import { fromGitProviderColumn, toGitProviderColumn } from './git-provider-column';

/** One `GitRepositoryWebhook` row, as read back. */
export interface RepositoryWebhookRow {
  /** Webhook id (the delivery URL segment). */
  id: string;
  /** The repository link it belongs to. */
  gitRepositoryId: string;
  /** The project it belongs to. */
  projectId: string;
  /** Stored provider enum value. */
  provider: GitProviderColumn;
  /** Stored status enum value. */
  status: GitRepositoryWebhookStatus;
  /** The provider's hook id, or null. */
  providerHookId: string | null;
  /** A stored failure reason, or null. */
  failureReason: string | null;
  /** Ciphertext of the shared secret, or null. */
  encryptedSecret: string | null;
  /** When registration was last attempted. */
  lastAttemptAt: Date | null;
  /** When a verified delivery last arrived. */
  lastDeliveryAt: Date | null;
  /** When a push last asked for a refresh. */
  refreshRequestedAt: Date | null;
}

/** The writable state columns — everything but the keys, the secret and the delivery timestamps. */
type RepositoryWebhookStateColumns = Pick<
  RepositoryWebhookRow,
  'gitRepositoryId' | 'projectId' | 'provider' | 'status' | 'providerHookId' | 'failureReason' | 'lastAttemptAt'
>;

/** Selects one row by its id or by its project. */
export interface RepositoryWebhookRowLookup {
  /** The unique key to match. */
  where: { id: string } | { projectId: string };
}

/** Creates the row with the given id, or updates it. */
export interface RepositoryWebhookRowUpsert {
  /** The row's id. */
  where: { id: string };
  /** The columns of a new row. */
  create: RepositoryWebhookStateColumns & { id: string; encryptedSecret?: string };
  /** The columns rewritten on an existing row. */
  update: RepositoryWebhookStateColumns & { encryptedSecret?: string };
}

/** Rewrites the delivery timestamps of the row with the given id, if it still exists. */
export interface RepositoryWebhookDeliveryUpdate {
  /** The row's id. */
  where: { id: string };
  /** The delivery timestamps to write. */
  data: { lastDeliveryAt: Date; refreshRequestedAt?: Date };
}

/** Deletes a project's rows. */
export interface RepositoryWebhookRowDeletion {
  /** The project whose rows to delete. */
  where: { projectId: string };
}

/**
 * The slice of the Prisma `gitRepositoryWebhook` delegate this repository uses — the generated
 * delegate satisfies it structurally, and a unit test can substitute a plain fake for it.
 */
export interface RepositoryWebhookRowStore {
  /**
   * Reads one row.
   *
   * @param query - Which row to read.
   * @returns The row, or null.
   */
  findUnique(query: RepositoryWebhookRowLookup): Promise<RepositoryWebhookRow | null>;
  /**
   * Creates or updates one row.
   *
   * @param command - The row to create or update.
   * @returns The written row (unused).
   */
  upsert(command: RepositoryWebhookRowUpsert): Promise<unknown>;
  /**
   * Writes the delivery timestamps of a row that may have been deleted meanwhile.
   *
   * @param command - The row and the delivery timestamps to write.
   * @returns How many rows were updated.
   */
  updateMany(command: RepositoryWebhookDeliveryUpdate): Promise<{ count: number }>;
  /**
   * Deletes rows.
   *
   * @param command - The project whose rows to delete.
   * @returns How many rows were deleted.
   */
  deleteMany(command: RepositoryWebhookRowDeletion): Promise<{ count: number }>;
}

/** Reads a stored failure reason back, dropping any value the domain no longer knows. */
function toFailureReason(stored: string | null): RepositoryWebhookFailureReason | null {
  return REPOSITORY_WEBHOOK_FAILURE_REASONS.find((reason) => reason === stored) ?? null;
}

function toDomain(row: RepositoryWebhookRow): RepositoryWebhook {
  const failureReason = toFailureReason(row.failureReason);
  // A row whose stored reason the domain no longer recognizes is still a failed registration.
  const reason = row.status === 'FAILED' ? (failureReason ?? 'provider_rejected') : failureReason;
  return new RepositoryWebhook(
    RepositoryWebhookId.create(row.id),
    ProjectId.create(row.projectId),
    GitRepositoryId.create(row.gitRepositoryId),
    fromGitProviderColumn(row.provider),
    row.status,
    row.providerHookId,
    reason,
    row.lastAttemptAt,
    row.lastDeliveryAt,
    row.refreshRequestedAt,
  );
}

/**
 * Prisma-backed {@link RepositoryWebhookRepository}. The shared secret is encrypted with the same
 * dedicated key as stored git credentials (`git.credentialEncryptionKey`) before it is written, and
 * decrypted only by {@link PrismaRepositoryWebhookRepository.loadSecret}.
 */
export class PrismaRepositoryWebhookRepository implements RepositoryWebhookRepository {
  /**
   * @param rows - The `gitRepositoryWebhook` delegate of a Prisma client (or a fake of it).
   * @param encryption - Encrypts and decrypts the shared secret at rest.
   */
  constructor(
    private readonly rows: RepositoryWebhookRowStore,
    private readonly encryption: SessionEncryption,
  ) {}

  /**
   * Reads a webhook by the id its delivery URL carries.
   *
   * @param id - The id from the delivery URL.
   * @returns The webhook, or null.
   */
  async findById(id: RepositoryWebhookId): Promise<RepositoryWebhook | null> {
    const row = await this.rows.findUnique({ where: { id: id.value } });
    return row ? toDomain(row) : null;
  }

  /**
   * Reads the webhook of a project's repository.
   *
   * @param projectId - Whose repository's webhook to read.
   * @returns The project's webhook, or null.
   */
  async findByProjectId(projectId: ProjectId): Promise<RepositoryWebhook | null> {
    const row = await this.rows.findUnique({ where: { projectId: projectId.value } });
    return row ? toDomain(row) : null;
  }

  /**
   * Upserts the registration state. The delivery timestamps are never written here — only
   * {@link recordDelivery} does — so a concurrent delivery is never reverted by a registration save.
   *
   * @param webhook - The webhook to persist.
   * @param secret - A secret to encrypt and store; omitted keeps the stored one.
   * @returns Resolves once persisted.
   */
  async save(webhook: RepositoryWebhook, secret?: string): Promise<void> {
    const state: RepositoryWebhookStateColumns = {
      gitRepositoryId: webhook.gitRepositoryId.value,
      projectId: webhook.projectId.value,
      provider: toGitProviderColumn(webhook.provider),
      status: webhook.status,
      providerHookId: webhook.providerHookId,
      failureReason: webhook.failureReason,
      lastAttemptAt: webhook.lastAttemptAt,
    };
    const encryptedSecret = secret === undefined ? {} : { encryptedSecret: this.encryption.encrypt(secret) };
    await this.rows.upsert({
      where: { id: webhook.id.value },
      create: { id: webhook.id.value, ...state, ...encryptedSecret },
      update: { ...state, ...encryptedSecret },
    });
  }

  /**
   * Decrypts a webhook's shared secret.
   *
   * @param id - Identifies the webhook whose secret to decrypt.
   * @returns The decrypted secret, or null when the row or its secret is absent.
   */
  async loadSecret(id: RepositoryWebhookId): Promise<string | null> {
    const row = await this.rows.findUnique({ where: { id: id.value } });
    if (row?.encryptedSecret == null) return null;
    return this.encryption.decrypt(row.encryptedSecret);
  }

  /**
   * Records a verified delivery.
   *
   * @param id - Identifies the webhook the delivery was for.
   * @param receivedAt - When the delivery arrived.
   * @param refreshRequested - Whether it asked for a refresh.
   * @returns Resolves once written; a row deleted meanwhile is left absent.
   */
  async recordDelivery(id: RepositoryWebhookId, receivedAt: Date, refreshRequested: boolean): Promise<void> {
    await this.rows.updateMany({
      where: { id: id.value },
      data: refreshRequested ? { lastDeliveryAt: receivedAt, refreshRequestedAt: receivedAt } : { lastDeliveryAt: receivedAt },
    });
  }

  /**
   * Removes a project's webhook record.
   *
   * @param projectId - The project whose webhook record to remove.
   * @returns Resolves once removed.
   */
  async deleteByProjectId(projectId: ProjectId): Promise<void> {
    await this.rows.deleteMany({ where: { projectId: projectId.value } });
  }
}
