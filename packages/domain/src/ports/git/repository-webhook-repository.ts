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
   * @throws {RepositoryNotConnectedError} When the repository link is gone (disconnected, or its
   *   project deleted).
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
   * Records that a fetch found a remote change no delivery announced, without rewriting the rest of
   * the record (a registration or a delivery may be writing it at the same moment). Only an `ACTIVE`
   * webhook is marked: any other is not expected to deliver.
   *
   * @param id - The webhook the change should have come through.
   * @param seenAt - When the fetch saw the change.
   * @returns Resolves once recorded; a webhook deleted or no longer active meanwhile is left as is.
   */
  recordMissedDelivery(id: RepositoryWebhookId, seenAt: Date): Promise<void>;

  /**
   * Takes the right to call the provider for this webhook, across every process: a registration
   * or a verification runs only while holding it, so two workers (or two sweeps) never create two
   * hooks for one repository. Creates the record (as given) when there is none yet — a concurrent
   * creation for the same project then loses — and otherwise succeeds only when no unexpired claim
   * is held. Never waits.
   *
   * @param webhook - The webhook to claim; written as is when no record exists yet.
   * @param until - When the claim lapses if its holder never releases it (it crashed).
   * @param now - The current time, against which an earlier claim's expiry is compared.
   * @returns A token naming this claim when it was taken; null when another holder has it.
   * @throws {RepositoryNotConnectedError} When the repository link is gone (disconnected, or its
   *   project deleted).
   */
  claimRegistration(webhook: RepositoryWebhook, until: Date, now: Date): Promise<string | null>;

  /**
   * Gives up a claim {@link RepositoryWebhookRepository.claimRegistration} took. A no-op when the
   * record is gone or the claim has since lapsed and been taken by another holder — a holder only
   * ever releases its own claim.
   *
   * @param id - The claimed webhook.
   * @param claimToken - The token the claim was taken with.
   * @returns Resolves once released.
   */
  releaseRegistration(id: RepositoryWebhookId, claimToken: string): Promise<void>;

  /**
   * Removes a project's webhook record. A no-op when it has none.
   *
   * @param projectId - The project whose webhook record to remove.
   * @returns Resolves once removed.
   */
  deleteByProjectId(projectId: ProjectId): Promise<void>;
}
