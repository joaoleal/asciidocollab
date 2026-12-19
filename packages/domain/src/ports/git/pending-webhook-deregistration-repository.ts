import type { ProjectId } from '../../value-objects/ids/project-id';
import type { RepositoryWebhookId } from '../../value-objects/ids/repository-webhook-id';
import type { GitProvider } from '../../value-objects/project/git-provider';
import type { WebhookProviderCredential } from './repository-webhook-registrar';

/**
 * A provider hook still to be deleted after its project was deleted: everything the deletion needs,
 * copied out of the project's rows before they cascaded away. Kept until the provider confirms the
 * deletion or the attempts run out.
 */
export interface PendingWebhookDeregistration {
  /** Identifies this pending deregistration. */
  readonly id: string;
  /** The deleted project — kept only to make sure it really is gone before the hook is deleted. */
  readonly projectId: ProjectId;
  /** The webhook's id, which its delivery (callback) URL carries — how a hook with no recorded id is found. */
  readonly webhookId: RepositoryWebhookId;
  /** The provider the hook lives on. */
  readonly provider: GitProvider;
  /** The repository's remote URL, from which the provider API resource is derived. */
  readonly remoteUrl: string;
  /** The provider's id for the hook, or null when a registration may have created one never recorded. */
  readonly providerHookId: string | null;
  /** How many deletions were already attempted and failed. */
  readonly attempts: number;
}

/**
 * Persistence for hooks left on providers by deleted projects. Recorded by the API at deletion time
 * (no provider call there: only the git worker may reach a provider), then worked off by the worker.
 * The credential is copied still encrypted and decrypted only by
 * {@link PendingWebhookDeregistrationRepository.loadCredential}, inside the worker.
 */
export interface PendingWebhookDeregistrationRepository {
  /**
   * Copies what deleting a project's provider hook needs — the webhook's ids, the remote, and the
   * encrypted credential — into a record the project's deletion does not cascade to. Must run BEFORE
   * the project is deleted. A no-op when the project has no webhook that may exist on the provider,
   * or no stored credential to delete it with.
   *
   * @param projectId - The project about to be deleted.
   * @param now - When it was recorded; the first deletion attempt is due at once.
   * @returns True when a pending deregistration was recorded.
   */
  recordForProject(projectId: ProjectId, now: Date): Promise<boolean>;

  /**
   * Lists the records whose next deletion attempt is due.
   *
   * @param now - The current time.
   * @param limit - The most records to return.
   * @returns The records whose next attempt is due, oldest first.
   */
  findDue(now: Date, limit: number): Promise<PendingWebhookDeregistration[]>;

  /**
   * Decrypts the credential copied with a record. Never logged.
   *
   * @param id - The record whose credential to decrypt.
   * @returns The credential, or null when the record is gone.
   */
  loadCredential(id: string): Promise<WebhookProviderCredential | null>;

  /**
   * Forgets a record — the hook is deleted, or will never be.
   *
   * @param id - The record to forget.
   * @returns Resolves once removed; a no-op when it is already gone.
   */
  remove(id: string): Promise<void>;

  /**
   * Records one more failed attempt and when to try again.
   *
   * @param id - The record whose attempt failed.
   * @param nextAttemptAt - When the next attempt is due.
   * @returns Resolves once recorded.
   */
  postpone(id: string, nextAttemptAt: Date): Promise<void>;
}
