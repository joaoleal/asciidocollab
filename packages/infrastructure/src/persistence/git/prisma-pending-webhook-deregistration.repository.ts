import type { GitProvider as GitProviderColumn } from '@prisma/client';
import {
  ProjectId,
  RepositoryWebhookId,
  type PendingWebhookDeregistration,
  type PendingWebhookDeregistrationRepository,
  type WebhookProviderCredential,
} from '@asciidocollab/domain';
import { SessionEncryption } from '../../services/session-encryption';
import { fromGitProviderColumn } from './git-provider-column';
import { repositoryWebhookFromRow, type RepositoryWebhookRow } from './prisma-repository-webhook.repository';

/** One `GitWebhookDeregistration` row, as read back. */
export interface PendingWebhookDeregistrationRow {
  /** Row id. */
  id: string;
  /** The deleted project. */
  projectId: string;
  /** The webhook id its delivery URL carried. */
  webhookId: string;
  /** Stored provider enum value. */
  provider: GitProviderColumn;
  /** The repository's remote URL. */
  remoteUrl: string;
  /** The provider's hook id, or null. */
  providerHookId: string | null;
  /** Credential ciphertext copied from `GitCredential`. */
  encryptedToken: string;
  /** The account username stored with the credential, or null. */
  accountUsername: string | null;
  /** The Data Center server URL stored with the credential, or null. */
  serverUrl: string | null;
  /** Failed attempts so far. */
  attempts: number;
}

/** The new row {@link PrismaPendingWebhookDeregistrationRepository.recordForProject} writes. */
export type PendingWebhookDeregistrationRowCreate = Omit<PendingWebhookDeregistrationRow, 'id' | 'attempts'> & {
  /** When the first attempt is due. */
  nextAttemptAt: Date;
};

/** Selects a project's one row of a per-project table (its webhook, repository link or credential). */
export interface ProjectRowLookup {
  /** The project whose row to read. */
  where: { projectId: string };
}

/** The credential columns copied into a pending deregistration, still encrypted. */
export interface StoredCredentialColumns {
  /** AES-256-GCM ciphertext of the token. */
  encryptedToken: string;
  /** The account username stored with the token, or null. */
  accountUsername: string | null;
  /** The Data Center server URL stored with the token, or null. */
  serverUrl: string | null;
}

/** Selects the due pending deregistrations, oldest first. */
export interface DueDeregistrationQuery {
  /** Only rows whose next attempt is due. */
  where: { nextAttemptAt: { lte: Date } };
  /** Oldest first. */
  orderBy: { createdAt: 'asc' };
  /** The most rows to return. */
  take: number;
}

/** Inserts one pending deregistration. */
export interface DeregistrationInsert {
  /** The row's columns. */
  data: PendingWebhookDeregistrationRowCreate;
}

/** Selects one pending deregistration by id. */
export interface DeregistrationById {
  /** The row's id. */
  where: { id: string };
}

/** Counts one more failed attempt on a row and reschedules it. */
export interface DeregistrationPostponement {
  /** The row's id. */
  where: { id: string };
  /** One more attempt, and when the next is due. */
  data: { attempts: { increment: 1 }; nextAttemptAt: Date };
}

/** Reads a deleting project's webhook. */
export interface ProjectWebhookReader {
  /**
   * Reads the project's webhook.
   *
   * @param query - The project to read for.
   * @returns The row, or null.
   */
  findUnique(query: ProjectRowLookup): Promise<RepositoryWebhookRow | null>;
}

/** Reads a deleting project's repository link, for its remote URL. */
export interface ProjectRepositoryReader {
  /**
   * Reads the project's repository link.
   *
   * @param query - The project to read for.
   * @returns The row, or null.
   */
  findUnique(query: ProjectRowLookup): Promise<{ remoteUrl: string } | null>;
}

/** Reads a project's stored credential without decrypting it. */
export interface ProjectCredentialReader {
  /**
   * Reads the project's credential columns.
   *
   * @param query - The project to read for.
   * @returns The columns, or null.
   */
  findUnique(query: ProjectRowLookup): Promise<StoredCredentialColumns | null>;
}

/** Reads and writes the pending-deregistration table. */
export interface DeregistrationRowStore {
  /**
   * Inserts one pending deregistration.
   *
   * @param command - Carries the row to insert.
   * @returns The created row (unused).
   */
  create(command: DeregistrationInsert): Promise<unknown>;
  /**
   * Lists due rows.
   *
   * @param query - Due before when, in which order, how many.
   * @returns The matching rows.
   */
  findMany(query: DueDeregistrationQuery): Promise<PendingWebhookDeregistrationRow[]>;
  /**
   * Reads one row.
   *
   * @param query - Names the row's id.
   * @returns The row, or null.
   */
  findUnique(query: DeregistrationById): Promise<PendingWebhookDeregistrationRow | null>;
  /**
   * Deletes one row, if present.
   *
   * @param command - Names the row's id.
   * @returns How many rows were deleted.
   */
  deleteMany(command: DeregistrationById): Promise<{ count: number }>;
  /**
   * Reschedules one row, if present.
   *
   * @param command - Names the row, its next due time and the attempt increment.
   * @returns How many rows were updated.
   */
  updateMany(command: DeregistrationPostponement): Promise<{ count: number }>;
}

/**
 * The slices of the Prisma client this repository uses — the generated client satisfies it
 * structurally, and a unit test can substitute plain fakes.
 */
export interface PendingWebhookDeregistrationStore {
  /** Reads the deleting project's webhook, before the cascade removes it. */
  gitRepositoryWebhook: ProjectWebhookReader;
  /** Reads the project's repository link. */
  gitRepository: ProjectRepositoryReader;
  /** Reads the project's stored credential, still encrypted. */
  gitCredential: ProjectCredentialReader;
  /** The pending-deregistration table. */
  gitWebhookDeregistration: DeregistrationRowStore;
}

/**
 * Prisma-backed {@link PendingWebhookDeregistrationRepository}. The credential is copied as stored —
 * ciphertext under `git.credentialEncryptionKey` — so the API process recording a deletion never
 * decrypts it; only the worker does, through {@link PrismaPendingWebhookDeregistrationRepository.loadCredential}.
 */
export class PrismaPendingWebhookDeregistrationRepository implements PendingWebhookDeregistrationRepository {
  /**
   * @param prisma - The Prisma client (or a fake of the slices it uses).
   * @param encryption - Decrypts the copied credential; only the worker's instance is ever asked to.
   */
  constructor(
    private readonly prisma: PendingWebhookDeregistrationStore,
    private readonly encryption: SessionEncryption,
  ) {}

  /**
   * Copies the project's webhook, remote and encrypted credential into a pending deregistration.
   *
   * @param projectId - The project about to be deleted.
   * @param now - When the first attempt is due.
   * @returns True when a record was written.
   */
  async recordForProject(projectId: ProjectId, now: Date): Promise<boolean> {
    const where = { projectId: projectId.value };
    const webhook = await this.prisma.gitRepositoryWebhook.findUnique({ where });
    if (webhook === null || !repositoryWebhookFromRow(webhook).mayExistOnProvider) return false;
    const repository = await this.prisma.gitRepository.findUnique({ where });
    const credential = await this.prisma.gitCredential.findUnique({ where });
    if (repository === null || credential === null) return false;
    await this.prisma.gitWebhookDeregistration.create({
      data: {
        projectId: projectId.value,
        webhookId: webhook.id,
        provider: webhook.provider,
        remoteUrl: repository.remoteUrl,
        providerHookId: webhook.providerHookId,
        encryptedToken: credential.encryptedToken,
        accountUsername: credential.accountUsername,
        serverUrl: credential.serverUrl,
        nextAttemptAt: now,
      },
    });
    return true;
  }

  /**
   * Lists the records due an attempt.
   *
   * @param now - The current time.
   * @param limit - The most records to return.
   * @returns The due records, oldest first.
   */
  async findDue(now: Date, limit: number): Promise<PendingWebhookDeregistration[]> {
    const rows = await this.prisma.gitWebhookDeregistration.findMany({
      where: { nextAttemptAt: { lte: now } },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });
    return rows.map((row) => ({
      id: row.id,
      projectId: ProjectId.create(row.projectId),
      webhookId: RepositoryWebhookId.create(row.webhookId),
      provider: fromGitProviderColumn(row.provider),
      remoteUrl: row.remoteUrl,
      providerHookId: row.providerHookId,
      attempts: row.attempts,
    }));
  }

  /**
   * Decrypts a record's credential.
   *
   * @param id - The record.
   * @returns The plaintext credential, or null when the record is gone.
   */
  async loadCredential(id: string): Promise<WebhookProviderCredential | null> {
    const row = await this.prisma.gitWebhookDeregistration.findUnique({ where: { id } });
    if (row === null) return null;
    return { token: this.encryption.decrypt(row.encryptedToken), accountUsername: row.accountUsername, serverUrl: row.serverUrl };
  }

  /**
   * Forgets a record.
   *
   * @param id - The record.
   * @returns Resolves once deleted.
   */
  async remove(id: string): Promise<void> {
    await this.prisma.gitWebhookDeregistration.deleteMany({ where: { id } });
  }

  /**
   * Counts one more failed attempt and reschedules the record.
   *
   * @param id - The record.
   * @param nextAttemptAt - When to try again.
   * @returns Resolves once written.
   */
  async postpone(id: string, nextAttemptAt: Date): Promise<void> {
    await this.prisma.gitWebhookDeregistration.updateMany({ where: { id }, data: { attempts: { increment: 1 }, nextAttemptAt } });
  }
}
