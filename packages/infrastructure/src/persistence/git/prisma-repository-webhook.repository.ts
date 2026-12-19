import { randomUUID } from 'node:crypto';
import { Prisma, type GitProvider as GitProviderColumn, type GitRepositoryWebhookStatus } from '@prisma/client';
import {
  GitRepositoryId,
  ProjectId,
  REPOSITORY_WEBHOOK_FAILURE_REASONS,
  RepositoryNotConnectedError,
  RepositoryWebhook,
  RepositoryWebhookId,
  type RepositoryWebhookFailureReason,
  type RepositoryWebhookRepository,
} from '@asciidocollab/domain';
import { SessionEncryption } from '../../services/session-encryption';
import { isForeignKeyViolation } from './prisma-constraint-errors';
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
  /** When the provider last confirmed the hook still exists. */
  lastVerifiedAt: Date | null;
  /** The provider's sanitised explanation of the last failed registration; null/absent when none. */
  failureDetail?: string | null;
  /** When a fetch last found a remote change no delivery announced; null/absent when none has. */
  missedDeliveryAt?: Date | null;
  /** The token of the registration claim currently held, or null/absent. */
  claimToken?: string | null;
  /** When the held claim lapses, or null/absent. */
  claimExpiresAt?: Date | null;
}

/**
 * The writable state columns — everything but the keys, the secret, the delivery timestamps and the
 * missed-delivery time, which only their dedicated conditional writes set.
 */
type RepositoryWebhookStateColumns = Pick<
  RepositoryWebhookRow,
  | 'gitRepositoryId'
  | 'projectId'
  | 'provider'
  | 'status'
  | 'providerHookId'
  | 'failureReason'
  | 'failureDetail'
  | 'lastAttemptAt'
  | 'lastVerifiedAt'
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

/** Creates one row — how a registration claim creates the record it claims. */
export interface RepositoryWebhookRowCreate {
  /** The new row's columns, its claim included. */
  data: RepositoryWebhookStateColumns & { id: string; claimToken: string; claimExpiresAt: Date };
}

/**
 * Which row a conditional update matches: by id alone (a delivery, which must survive a concurrent
 * registration save), by id while active (a missed delivery), by id when its claim is free or lapsed
 * (taking a claim), or by id and claim token (releasing one's own claim).
 */
export type RepositoryWebhookRowFilter =
  | { id: string }
  | { id: string; status: 'ACTIVE' }
  | { id: string; OR: [{ claimExpiresAt: null }, { claimExpiresAt: { lt: Date } }] }
  | { id: string; claimToken: string };

/** Rewrites some columns of the row matching a filter, if it still matches. */
export interface RepositoryWebhookRowUpdate {
  /** The row and the condition it must meet. */
  where: RepositoryWebhookRowFilter;
  /** The delivery timestamps, the missed-delivery time, or the claim columns, to write. */
  data:
    | { lastDeliveryAt: Date; refreshRequestedAt?: Date }
    | { missedDeliveryAt: Date }
    | { claimToken: string | null; claimExpiresAt: Date | null };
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
   * Creates one row; a second row for the same id, project or repository fails with Prisma's
   * unique-constraint error (`P2002`).
   *
   * @param command - The row to create.
   * @returns The created row (unused).
   */
  create(command: RepositoryWebhookRowCreate): Promise<unknown>;
  /**
   * Conditionally rewrites columns of a row that may have changed or been deleted meanwhile.
   *
   * @param command - The row, the condition, and the columns to write.
   * @returns How many rows were updated.
   */
  updateMany(command: RepositoryWebhookRowUpdate): Promise<{ count: number }>;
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

/** True when `error` is the unique-constraint violation a concurrent creation of the same row fails with. */
function isUniqueConflict(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/**
 * Reads a stored webhook row back as the domain entity.
 *
 * @param row - The stored row.
 * @returns The webhook it records.
 */
export function repositoryWebhookFromRow(row: RepositoryWebhookRow): RepositoryWebhook {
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
    row.lastVerifiedAt,
    // A detail is only meaningful on a failed registration; one left on another row is dropped.
    row.status === 'FAILED' ? (row.failureDetail ?? null) : null,
    row.missedDeliveryAt ?? null,
  );
}

/** The registration-state columns a webhook is written with. */
function stateColumnsOf(webhook: RepositoryWebhook): RepositoryWebhookStateColumns {
  return {
    gitRepositoryId: webhook.gitRepositoryId.value,
    projectId: webhook.projectId.value,
    provider: toGitProviderColumn(webhook.provider),
    status: webhook.status,
    providerHookId: webhook.providerHookId,
    failureReason: webhook.failureReason,
    failureDetail: webhook.failureDetail,
    lastAttemptAt: webhook.lastAttemptAt,
    lastVerifiedAt: webhook.lastVerifiedAt,
  };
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
    return row ? repositoryWebhookFromRow(row) : null;
  }

  /**
   * Reads the webhook of a project's repository.
   *
   * @param projectId - Whose repository's webhook to read.
   * @returns The project's webhook, or null.
   */
  async findByProjectId(projectId: ProjectId): Promise<RepositoryWebhook | null> {
    const row = await this.rows.findUnique({ where: { projectId: projectId.value } });
    return row ? repositoryWebhookFromRow(row) : null;
  }

  /**
   * Upserts the registration state. The delivery timestamps are never written here — only
   * {@link recordDelivery} does — so a concurrent delivery is never reverted by a registration save.
   *
   * @param webhook - The webhook to persist.
   * @param secret - A secret to encrypt and store; omitted keeps the stored one.
   * @returns Resolves once persisted.
   * @throws {RepositoryNotConnectedError} When the repository link is gone (disconnected, or its
   *   project deleted).
   */
  async save(webhook: RepositoryWebhook, secret?: string): Promise<void> {
    const state = stateColumnsOf(webhook);
    const encryptedSecret = secret === undefined ? {} : { encryptedSecret: this.encryption.encrypt(secret) };
    try {
      await this.rows.upsert({
        where: { id: webhook.id.value },
        create: { id: webhook.id.value, ...state, ...encryptedSecret },
        update: { ...state, ...encryptedSecret },
      });
    } catch (error) {
      if (isForeignKeyViolation(error)) throw new RepositoryNotConnectedError();
      throw error;
    }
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
   * Records a remote change no delivery announced — a conditional update that matches only an
   * `ACTIVE` row, written alone so a concurrent registration save or delivery is never reverted.
   *
   * @param id - Identifies the webhook the change should have come through.
   * @param seenAt - When the fetch saw the change.
   * @returns Resolves once written; a row deleted or no longer active meanwhile is left as is.
   */
  async recordMissedDelivery(id: RepositoryWebhookId, seenAt: Date): Promise<void> {
    await this.rows.updateMany({ where: { id: id.value, status: 'ACTIVE' }, data: { missedDeliveryAt: seenAt } });
  }

  /**
   * Takes the cross-process registration claim: creates the record with the claim when the project
   * has none (a concurrent creation loses on the unique keys), otherwise a conditional update that
   * matches only while no unexpired claim is held. Two contenders for a lapsed claim cannot both win:
   * Postgres re-evaluates the second update's condition against the first's committed row.
   *
   * @param webhook - The webhook to claim; written as is when no record exists.
   * @param until - When the claim lapses.
   * @param now - The current time.
   * @returns The claim's token, or null when another holder has it.
   * @throws {RepositoryNotConnectedError} When the repository link is gone (disconnected, or its
   *   project deleted).
   */
  async claimRegistration(webhook: RepositoryWebhook, until: Date, now: Date): Promise<string | null> {
    const claimToken = randomUUID();
    const existing = await this.rows.findUnique({ where: { projectId: webhook.projectId.value } });
    if (existing === null) {
      try {
        await this.rows.create({
          data: { id: webhook.id.value, ...stateColumnsOf(webhook), claimToken, claimExpiresAt: until },
        });
        return claimToken;
      } catch (error) {
        if (isUniqueConflict(error)) return null;
        if (isForeignKeyViolation(error)) throw new RepositoryNotConnectedError();
        throw error;
      }
    }
    const taken = await this.rows.updateMany({
      where: { id: existing.id, OR: [{ claimExpiresAt: null }, { claimExpiresAt: { lt: now } }] },
      data: { claimToken, claimExpiresAt: until },
    });
    return taken.count === 1 ? claimToken : null;
  }

  /**
   * Releases a claim, only if it is still this holder's.
   *
   * @param id - The claimed webhook.
   * @param claimToken - The token the claim was taken with.
   * @returns Resolves once released.
   */
  async releaseRegistration(id: RepositoryWebhookId, claimToken: string): Promise<void> {
    await this.rows.updateMany({ where: { id: id.value, claimToken }, data: { claimToken: null, claimExpiresAt: null } });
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
