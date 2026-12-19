import { GitRepository } from '../../entities/git-repository';
import { RepositoryWebhookRepository } from '../../ports/git/repository-webhook-repository';
import {
  RepositoryWebhookRegistrarRegistry,
  WebhookProviderCredential,
} from '../../ports/git/repository-webhook-registrar';
import { DomainError } from '../../errors/domain-error';
import { Result } from '../../types/result';

/** Input for {@link DeregisterRepositoryWebhookUseCase.execute}. */
export interface DeregisterRepositoryWebhookInput {
  /** The repository being disconnected. */
  readonly repository: GitRepository;
  /** Its decrypted credential, or null when none is stored (then the provider is not contacted). */
  readonly credential: WebhookProviderCredential | null;
}

/** Whether the provider confirmed the hook was deleted (or already gone). */
export interface DeregisterRepositoryWebhookResult {
  /** True only when a registered hook was deleted from the provider. */
  readonly deregistered: boolean;
}

/**
 * Deletes a repository's push webhook from its provider when the repository is disconnected, then
 * forgets it. Best-effort by design: a provider that refuses or cannot be reached must not block the
 * disconnect, and the record is forgotten either way — the orphaned hook's deliveries then name an
 * unknown webhook and are refused, and providers disable hooks whose deliveries keep failing.
 */
export class DeregisterRepositoryWebhookUseCase {
  /**
   * @param webhookRepository - Reads and forgets the repository's webhook.
   * @param registrars - Chooses the provider's registrar.
   */
  constructor(
    private readonly webhookRepository: RepositoryWebhookRepository,
    private readonly registrars: RepositoryWebhookRegistrarRegistry,
  ) {}

  /**
   * @param input - The repository and its credential.
   * @returns Whether a registered hook was deleted from the provider. Never a failure.
   */
  async execute(input: DeregisterRepositoryWebhookInput): Promise<Result<DeregisterRepositoryWebhookResult, DomainError>> {
    const { repository, credential } = input;
    const webhook = await this.webhookRepository.findByProjectId(repository.projectId);
    if (webhook === null) return { success: true, value: { deregistered: false } };

    let deregistered = false;
    const registrar = this.registrars.forProvider(repository.provider);
    if (webhook.status === 'ACTIVE' && webhook.providerHookId !== null && credential !== null && registrar) {
      try {
        const outcome = await registrar.deregister({
          remoteUrl: repository.remoteUrl,
          providerHookId: webhook.providerHookId,
          credential,
        });
        deregistered = outcome.ok;
      } catch {
        deregistered = false;
      }
    }

    await this.webhookRepository.deleteByProjectId(repository.projectId);
    return { success: true, value: { deregistered } };
  }
}
