import { RepositoryWebhook } from '../../entities/repository-webhook';
import { RepositoryWebhookId } from '../../value-objects/ids/repository-webhook-id';
import { ProjectId } from '../../value-objects/ids/project-id';

/**
 * Persistence for repository push webhooks. The webhook's shared secret is stored beside the record
 * but outside the entity: an adapter encrypts it at rest, and hands it back only through
 * {@link RepositoryWebhookRepository.loadSecret}, the one place that needs it in the clear (checking a
 * delivery's signature, or presenting it to the provider at registration).
 */
export interface RepositoryWebhookRepository {
  /**
   * Reads the webhook an inbound delivery is addressed to.
   *
   * @param id - The webhook id a delivery URL carried.
   * @returns The webhook, or null when none has that id.
   */
  findById(id: RepositoryWebhookId): Promise<RepositoryWebhook | null>;

  /**
   * Reads the webhook registered for a project's connected repository.
   *
   * @param projectId - The project whose repository's webhook to read.
   * @returns The webhook, or null when the repository has none on record.
   */
  findByProjectId(projectId: ProjectId): Promise<RepositoryWebhook | null>;

  /**
   * Creates or replaces the webhook record (keyed by its id).
   *
   * @param webhook - The webhook to persist.
   * @param secret - The shared secret to store with it, encrypted by the adapter. When omitted the
   *   stored secret, if any, is kept.
   * @returns Resolves once persisted.
   */
  save(webhook: RepositoryWebhook, secret?: string): Promise<void>;

  /**
   * Decrypts the shared secret deliveries are verified against.
   *
   * @param id - The webhook whose secret to read.
   * @returns The plaintext shared secret, or null when the webhook or its secret is gone. Callers
   *   never log it or put it in an error.
   */
  loadSecret(id: RepositoryWebhookId): Promise<string | null>;

  /**
   * Records a verified delivery without rewriting the rest of the record — a delivery can arrive
   * while a worker is mid-way through registering, and must not revert what it writes.
   *
   * @param id - The webhook the delivery was for.
   * @param receivedAt - When it arrived.
   * @param refreshRequested - Whether it reported a push the repository's state depends on.
   * @returns Resolves once recorded; a webhook deleted meanwhile is left absent.
   */
  recordDelivery(id: RepositoryWebhookId, receivedAt: Date, refreshRequested: boolean): Promise<void>;

  /**
   * Removes a project's webhook record. A no-op when it has none.
   *
   * @param projectId - The project whose webhook record to remove.
   * @returns Resolves once removed.
   */
  deleteByProjectId(projectId: ProjectId): Promise<void>;
}
